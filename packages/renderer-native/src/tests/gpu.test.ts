import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { Effects, Env, Fog, Graphics2D, Graphics3D, Mat, Post, Scene3D, type CameraData3D } from "@motionscript/core";
import { decodeImage, encodePng, NativeRenderer } from "../index.js";
import { sunAt } from "./lab.js";

/**
 * The page's backend and render context, from the renderer's source: vitest
 * compiles it, but this package's Node tsconfig cannot check it, so only the
 * calls made here are typed. They become a public seam with the Node host.
 */
interface Backend {
    attach(renderer: unknown, memory: unknown, width: number, height: number): void;
    sync(doc: unknown): void;
    readPixels(): Promise<Uint8Array>;
}
interface Context {
    readonly doc: unknown;
    execute(callback: () => void): void;
    draw(g: Graphics2D): void;
}
const source = (path: string) => import(/* @vite-ignore */ new URL(`../../../renderer/web/src/${path}`, import.meta.url).href);
const { WgpuBackend } = (await source("backend-wgpu.ts")) as { WgpuBackend: new () => Backend };
const { WgpuRenderContext } = (await source("adapter/context.ts")) as {
    WgpuRenderContext: new (width: number, height: number, measure: () => { width: number; height: number }) => Context;
};

/** A machine with no GPU adapter (CI without lavapipe) skips these, saying so. */
const adapter = (() => {
    try {
        const probe = NativeRenderer.create(1, 1);
        probe.free();
        return true;
    } catch (e) {
        console.warn(`GPU tests skipped: ${(e as Error).message}`);
        return false;
    }
})();

const W = 64;
const H = 32;

/** What the page does per frame: draw into a context and sync its Doc into the backend; `read` reads it back. */
function drawn(draw: (g: Graphics2D) => Graphics2D): { renderer: NativeRenderer; read: () => Promise<Uint8Array> } {
    const renderer = NativeRenderer.create(W, H);
    const backend = new WgpuBackend();
    backend.attach(renderer, renderer.memory, W, H);
    const ctx = new WgpuRenderContext(W, H, () => ({ width: 0, height: 0 }));
    ctx.execute(() => ctx.draw(draw(new Graphics2D())));
    backend.sync(ctx.doc);
    return { renderer, read: () => backend.readPixels() };
}

async function frame(draw: (g: Graphics2D) => Graphics2D): Promise<Uint8Array> {
    const { renderer, read } = drawn(draw);
    const px = await read();
    renderer.free();
    return px;
}

const at = (px: Uint8Array, x: number, y: number) => [...px.subarray((y * W + x) * 4, (y * W + x) * 4 + 4)];

describe.skipIf(!adapter)("NativeRenderer under the page's WgpuBackend", () => {
    afterAll(() => NativeRenderer.releaseDevice());

    it("draws a rect covering the stage", async () => {
        const px = await frame((g) => g.rect({ width: W * 2, height: H * 2 }).fill("#ff0000"));
        expect(px.length).toBe(W * H * 4);
        expect(at(px, 0, 0)).toEqual([255, 0, 0, 255]);
        expect(at(px, W - 1, H - 1)).toEqual([255, 0, 0, 255]);
    });

    it("draws an ellipse in the middle and leaves the corners clear", async () => {
        const px = await frame((g) => g.ellipse({ width: 20, height: 20 }).fill("#0000ff"));
        expect(at(px, W / 2, H / 2)).toEqual([0, 0, 255, 255]);
        expect(at(px, 0, 0)).not.toEqual([0, 0, 255, 255]);
    });

    it("draws grain from an integer hash, so every GPU makes the same noise", async () => {
        const seed = 7.25;
        const px = await frame((g) => g.rect({ width: W * 2, height: H * 2 }).fill("#808080").effects(Effects.grain({ amount: 0.8, seed, colored: true })));
        // pcg3d as grain.wgsl has it, over the cell and the seed's bits.
        const seedBits = new Uint32Array(new Float32Array([seed]).buffer)[0];
        const noise = (x: number, y: number) => {
            const v = Uint32Array.of(x, y, seedBits).map((n) => Math.imul(n, 1664525) + 1013904223);
            const mix = () => {
                v[0] += Math.imul(v[1], v[2]);
                v[1] += Math.imul(v[2], v[0]);
                v[2] += Math.imul(v[0], v[1]);
            };
            mix();
            v.forEach((n, i) => (v[i] = n ^ (n >>> 16)));
            mix();
            return [...v].map((n) => (n >>> 8) / 2 ** 24 - 0.5);
        };
        let worst = 0;
        for (let y = 0; y < H; y++) {
            for (let x = 0; x < W; x++) {
                const got = at(px, x, y);
                noise(x, y).forEach((n, i) => (worst = Math.max(worst, Math.abs(got[i] - (128 + n * 0.8 * 255)))));
            }
        }
        // Rounding to 8 bits only; another hash is off by up to 200.
        expect(worst).toBeLessThanOrEqual(1);
    });

    it("exports a supersampled scene averaged down on the GPU, as a box filter over the full frame would", { timeout: 60_000 }, async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ms-export-"));
        try {
            const scene = (g: Graphics2D) => g.ellipse({ width: 40, height: 22 }).fill("#ff8000").rect({ x: 6, y: -4, width: 13, height: 9 }).fill("#2060ff");
            const { renderer, read } = drawn(scene);
            const full = await read();
            const out = path.join(dir, "out.mp4");
            const encoder = renderer.exportBegin({
                width: W / 2, height: H / 2, fps: 10, codec: "avc", container: "mp4", bitrate: 4_000_000, keyFrameInterval: 1,
                ffmpeg: "ffmpeg", preferSoftware: true, out,
            });
            for (let i = 0; i < 3; i++) renderer.exportFrame();
            renderer.exportFinish();
            renderer.free();
            expect(encoder).toBe("libx264");

            // The route this replaces: the full frame read back and averaged down by ffmpeg's area scaler, then the same encoder.
            const fullFile = path.join(dir, "full.rgba");
            fs.writeFileSync(fullFile, full);
            const reference = path.join(dir, "reference.mp4");
            execFileSync("ffmpeg", [
                "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgba", "-s", `${W}x${H}`, "-r", "10", "-i", fullFile,
                "-vf", `scale=${W / 2}:${H / 2}:flags=area:out_color_matrix=bt709:out_range=tv,format=yuv420p`,
                "-c:v", "libx264", "-preset", "veryfast", "-b:v", "4000000", reference,
            ]);
            const planes = (file: string) => execFileSync("ffmpeg", ["-v", "error", "-i", file, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "yuv420p", "-"]);
            const ours = planes(out);
            const theirs = planes(reference);
            const lumaBytes = (W / 2) * (H / 2);
            expect(ours.length).toBe(lumaBytes * 1.5);
            const psnr = (a: Uint8Array, b: Uint8Array) => {
                let sum = 0;
                for (let i = 0; i < a.length; i++) sum += (a[i] - b[i]) ** 2;
                return 10 * Math.log10((255 * 255) / Math.max(1e-9, sum / a.length));
            };
            const luma = psnr(ours.subarray(0, lumaBytes), theirs.subarray(0, lumaBytes));
            const chroma = psnr(ours.subarray(lumaBytes), theirs.subarray(lumaBytes));
            // Measured 56/54 dB: rounding on a frame of hard edges, encoded twice. Raw NV12 read as BT.601 and re-matrixed
            // (the colour tags given only as output options) measured 39/37; a wrong matrix or swapped chroma is under 20.
            expect(luma).toBeGreaterThan(50);
            expect(chroma).toBeGreaterThan(48);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it("exports a width that is not a multiple of 4 at its own size", { timeout: 60_000 }, async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ms-export-"));
        try {
            const renderer = NativeRenderer.create(36, 16);
            const backend = new WgpuBackend();
            backend.attach(renderer, renderer.memory, 36, 16);
            const ctx = new WgpuRenderContext(36, 16, () => ({ width: 0, height: 0 }));
            ctx.execute(() => ctx.draw(new Graphics2D().rect({ width: 72, height: 32 }).fill("#00ff00")));
            backend.sync(ctx.doc);
            const out = path.join(dir, "odd.mp4");
            renderer.exportBegin({ width: 18, height: 8, fps: 10, codec: "avc", container: "mp4", bitrate: 2_000_000, keyFrameInterval: 1, ffmpeg: "ffmpeg", preferSoftware: true, out });
            renderer.exportFrame();
            renderer.exportFinish();
            renderer.free();
            const size = execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=width,height", "-of", "csv=p=0", out], { encoding: "utf8" }).trim();
            expect(size).toBe("18,8");
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it("names the encoder an export would use, and none for an ffmpeg that does not run", () => {
        const r = NativeRenderer.create(8, 8);
        const software = r.videoEncoder("ffmpeg", "avc", true);
        expect(software.encoder).toBe("libx264");
        expect(software.hardware).toBe(false);
        expect(software.candidates[0]).toEqual({ name: "libx264", works: true });
        const missing = r.videoEncoder("/nonexistent/ffmpeg", "avc");
        expect(missing.encoder).toBeNull();
        expect(missing.candidates.every((c) => !c.works)).toBe(true);
        r.free();
    });

    it("reads back pixels that encode to a PNG", async () => {
        const px = await frame((g) => g.rect({ width: W * 2, height: H * 2 }).fill("#00ff00"));
        expect(decodeImage(encodePng(px, W, H))).toMatchObject({ width: W, height: H });
    });

    it("reports its adapter and stats like the WASM renderer", () => {
        const r = NativeRenderer.create(8, 8);
        expect(r.adapter_info()).not.toBe("");
        expect(r.stats().length).toBe(29);
        expect(r.effect_names()).toContain("blur");
        r.free();
        expect(() => r.stats()).toThrow(/freed/);
    });

    it("refuses an image that isn't pixels", () => {
        const r = NativeRenderer.create(8, 8);
        expect(() => r.upload_image(0, {}, false)).toThrow(/pixels/);
        r.upload_image(0, { width: 1, height: 1, data: new Uint8Array([255, 0, 0, 255]) }, false);
        r.free();
    });
});

const SW = 256;
const SH = 160;
const SHOT: CameraData3D = { type: "perspective", position: [0, 1.4, 7], target: [0, 0.3, 0], fov: 40 };

/** One renderer drawing 3D scenes over a page. */
function canvas(page?: string) {
    const renderer = NativeRenderer.create(SW, SH);
    const backend = new WgpuBackend();
    backend.attach(renderer, renderer.memory, SW, SH);
    const ctx = new WgpuRenderContext(SW, SH, () => ({ width: 0, height: 0 }));
    /** `shift`: the projection moved by that many texels, as an averaged frame's subframes move it by parts of one. */
    const draw = (scene: Scene3D, shift?: [number, number]) => {
        ctx.execute(() => {
            if (page) ctx.draw(new Graphics2D().rect({ width: SW, height: SH }).fill(page));
            ctx.draw(new Graphics2D().rect({ width: SW, height: SH }).fill(scene));
        });
        for (const image of (ctx.doc as { images: Array<{ scene3d?: unknown; sample3d?: number[] }> }).images) {
            if (image.scene3d) image.sample3d = shift && [...shift, 0, 0, 0, 0, 1];
        }
        backend.sync(ctx.doc);
        return backend.readPixels();
    };
    return { draw, free: () => renderer.free() };
}

describe.skipIf(!adapter)("a 3D scene through a camera that is not its document's shot", () => {
    afterAll(() => NativeRenderer.releaseDevice());

    const FREE: CameraData3D = { type: "perspective", position: [-5, 3.2, 3.5], target: [0.4, 0, 0], fov: 55 };

    /** A sky, air, contact shadows, a shadow map, glass and a glossy floor: a pass of every kind that goes back from a pixel to the scene. */
    const stage = (camera: CameraData3D) => new Scene3D()
        .camera(camera)
        .environment(Env.shader("fn sky(dir: vec3f) -> vec3f { return mix(vec3f(0.5, 0.35, 0.2), vec3f(0.1, 0.3, 0.8), smoothstep(-0.4, 0.8, dir.y)) + 0.15 * dir.x; }", { background: true }))
        .fog(Fog.volume("fn medium(in: VolumeIn) -> Medium { var m = new_medium(in); m.density = 0.05 * exp(-max(in.world.y, 0.0)); m.albedo = vec3f(0.9); return m; }", { reach: 20 }))
        .shadows(true)
        .indirect({ reach: 0.6 })
        .post(Post.ssr())
        .light({ type: "sun", intensity: 0.64, ...sunAt([3, 5, 2]), shadow: true })
        .draw(new Graphics3D()
            .plane({ width: 12, height: 12, rotation: [-90, 0, 0], position: [0, -0.7, 0], fill: "#8a8f96", roughness: 0.3 })
            .box({ width: 1.2, height: 1.2, depth: 1.2, position: [-1.4, 0, 0], rotation: [0, 30, 0], fill: "#c9432f", roughness: 0.8 })
            .sphere({ radius: 0.8, position: [1.3, 0.1, 0.4], fill: "#ffffff", roughness: 0.1, material: { glass: { thickness: 0.4 } } }));

    function studio() {
        const { draw, free } = canvas();
        return { shoot: (camera: CameraData3D, shift?: [number, number]) => draw(stage(camera), shift), free };
    }

    const difference = (a: Uint8Array, b: Uint8Array, [dx, dy]: [number, number] = [0, 0]) => {
        let sum = 0;
        let n = 0;
        for (let y = 24; y < SH - 24; y++) for (let x = 24; x < SW - 24; x++) for (let c = 0; c < 4; c++) {
            sum += Math.abs(a[(y * SW + x) * 4 + c] - b[((y + dy) * SW + x + dx) * 4 + c]);
            n++;
        }
        return sum / n;
    };

    it("draws what a new canvas would, and leaves nothing behind for the shot", { timeout: 60_000 }, async () => {
        const one = studio();
        const shot = await one.shoot(SHOT);
        const free = await one.shoot(FREE);
        const again = await one.shoot(SHOT);
        one.free();
        const other = studio();
        const fresh = await other.shoot(FREE);
        other.free();
        expect(difference(shot, free)).toBeGreaterThan(5);
        expect(difference(free, fresh)).toBe(0);
        expect(difference(shot, again)).toBe(0);
    });

    it("draws the same picture, moved, through an off-center projection", { timeout: 60_000 }, async () => {
        const one = studio();
        const centered = await one.shoot(FREE);
        const moved = await one.shoot(FREE, [12, 8]);
        one.free();
        const d = difference(centered, moved, [12, 8]);
        expect(difference(centered, moved)).toBeGreaterThan(3);
        expect(d).toBeLessThan(0.5);
    });

    it("shows a scene whole wherever its box falls on the canvas", { timeout: 60_000 }, async () => {
        const box = (x: number, unbounded: boolean) => {
            const g = new Graphics3D().box({ width: 2, height: 2, depth: 2, position: [x, 0.4, 0], rotation: [20, 30, 0], fill: "#c9432f" });
            // A sprite has no certain box, so the frame's end covers the whole canvas.
            if (unbounded) g.sprite({ position: [0, 0, 500], fill: "#ffffff" });
            return new Scene3D().camera(SHOT).light({ type: "ambient", intensity: 0.64 }).draw(g);
        };
        const one = canvas();
        const shown = (px: Uint8Array) => px.filter((v, i) => i % 4 === 0 && v !== 0).length;
        for (const [x, least] of [[0, 1000], [-4, 100], [4, 100], [40, 0]]) {
            const cropped = await one.draw(box(x, false));
            const whole = await one.draw(box(x, true));
            expect(Buffer.from(cropped).equals(Buffer.from(whole)), `box at ${x}`).toBe(true);
            expect(shown(cropped)).toBeGreaterThanOrEqual(least);
            if (!least) expect(shown(cropped)).toBe(0);
        }
        one.free();
    });
});

describe.skipIf(!adapter)("light a 3D surface gets from the scene around it", () => {
    afterAll(() => NativeRenderer.releaseDevice());

    const pixel = (px: Uint8Array, x: number, y: number) => [...px.subarray((y * SW + x) * 4, (y * SW + x) * 4 + 3)];
    const apart = (a: Uint8Array, b: Uint8Array) => a.reduce((n, v, i) => Math.max(n, Math.abs(v - b[i])), 0);

    /** Overlays, stacked and coplanar things among glossy ones, at random. */
    function pile(random: () => number, post: unknown[]) {
        const pick = <T,>(...of: T[]) => of[Math.floor(random() * of.length)];
        const g = new Graphics3D().plane({ width: 9, height: 9, rotation: [-90, 0, 0], position: [0, -0.8, 0], material: Mat.lit({ fill: "#8a8f96", roughness: 0.2 }) });
        for (let i = 0; i < 9; i++) {
            const overlay = random() < 0.35;
            const material = Mat.lit({
                fill: pick("#c9432f", "#2f6fc9", "#35b06a", "#e0b040"),
                roughness: pick(0.1, 0.3, 0.95),
                ...(overlay && pick<object>({ depthWrite: false }, { depthTest: false }, { depthTest: false, depthWrite: false })),
                ...(random() < 0.12 && { blend: "additive" }),
            } as never);
            const place = { material, renderOrder: pick(0, 0, 0, 1, 2), position: [pick(-1.5, -0.5, 0.5, 1.5), pick(-0.5, 0.2, 0.9), pick(-1, 0, 1)] as [number, number, number] };
            // Cards that face the camera share planes, and the same card lands on another now and then.
            if (random() < 0.5) g.plane({ width: 1.6, height: 1.2, ...place } as never);
            else g.box({ width: 1, height: 1, depth: 1, ...place } as never);
        }
        return new Scene3D().camera({ ...SHOT, position: [0, 0.3, 7] }).tone({ mapping: "none" }).post(post as never).light({ type: "ambient", intensity: 0.48 }).light({ type: "sun", intensity: 0.64, ...sunAt([2, 5, 4]) }).draw(g);
    }

    it("leaves a scene as it was where reflections are too faint to see", { timeout: 60_000 }, async () => {
        const one = canvas();
        // 395: two boxes with one front.
        for (const seed of [...Array.from({ length: 60 }, (_, i) => i + 1), 395]) {
            const random = () => {
                let s = seed * 7919;
                return () => ((s = (s * 48271) % 2147483647) / 2147483647);
            };
            const plain = await one.draw(pile(random(), []));
            const faint = await one.draw(pile(random(), [Post.ssr({ strength: 1e-6 })]));
            expect(apart(plain, faint), `pile ${seed}`).toBeLessThanOrEqual(1);
        }
        one.free();
    });

    it("keeps what a mirror or a traced reflection shows out of the occlusion", { timeout: 60_000 }, async () => {
        const one = canvas();
        const corner = (indirect: boolean, post: unknown[], mirror?: number) => new Scene3D()
            .camera({ type: "perspective", position: [0, 1.6, 6], target: [0, 0.4, 0], fov: 40 })
            .environment(Env.shader("fn sky(dir: vec3f) -> vec3f { return vec3f(1.2); }"))
            .tone({ mapping: "none" })
            .indirect(indirect && { reach: 0.8, bounce: 0 })
            .post(post as never)
            .draw(new Graphics3D()
                .plane({ width: 12, height: 12, rotation: [-90, 0, 0], material: Mat.lit({ fill: "#808080", metalness: 1, roughness: 0.15, mirror: mirror === undefined ? undefined : { amount: mirror } }) })
                .box({ width: 1.6, height: 1.6, depth: 1.6, position: [0, 0.8, 0], material: Mat.lit({ fill: "#ff7a1a", roughness: 1 }) }));
        for (const [name, post, mirror] of [["ssr", [Post.ssr()], undefined], ["mirror", [], 1]] as const) {
            const open = await one.draw(corner(false, [...post], mirror));
            const occluded = await one.draw(corner(true, [...post], mirror));
            let least = 1;
            // The floor in front of the box, from where they touch.
            for (let y = 103; y < 150; y++) for (let x = 100; x < 156; x++) {
                const [a, b] = [pixel(open, x, y), pixel(occluded, x, y)];
                for (let c = 0; c < 3; c++) if (a[c] > 40) least = Math.min(least, b[c] / a[c]);
            }
            expect(least, name).toBeGreaterThan(0.4);
        }
        one.free();
    });

    it("fogs clear glass only as far as it covers the page", { timeout: 60_000 }, async () => {
        const one = canvas("#305070");
        const ball = (fog: string | null, intensity: number) => {
            const scene = new Scene3D().camera(SHOT).tone({ mapping: "none" }).light({ type: "sun", intensity, ...sunAt([1, 3, 6]) })
                .draw(new Graphics3D().sphere({ radius: 1.2, position: [0, 0.3, 0], material: Mat.lit({ fill: "#ffffff", roughness: 0.25, glass: { thickness: 0 } }) }));
            return one.draw(fog ? scene.fog(Fog.exp({ color: fog, density: 0.12 })) : scene);
        };
        const light = (px: Uint8Array) => px.reduce((sum, v, i) => (i % 4 === 1 ? sum + v - 0x50 : sum), 0);
        // Unlit and with nothing behind it, it isn't there.
        expect(pixel(await ball("#ffffff", 0), SW / 2, SH / 2)).toEqual([0x30, 0x50, 0x70]);
        const [white, black] = [await ball("#ffffff", 0.95), await ball("#000000", 0.95)];
        expect(light(black)).toBeGreaterThan(1000);
        // Its highlight is light of its own, which white fog cannot darken.
        expect(light(white)).toBeGreaterThanOrEqual(light(black));
        one.free();
    });
});
