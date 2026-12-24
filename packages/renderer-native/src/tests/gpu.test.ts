import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { Env, Fog, Graphics2D, Graphics3D, Post, Scene3D, type CameraData3D } from "@motionscript/core";
import { decodeImage, encodePng, NativeRenderer } from "../index.js";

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
        expect(r.stats().length).toBe(21);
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

describe.skipIf(!adapter)("a 3D scene through a camera that is not its document's shot", () => {
    afterAll(() => NativeRenderer.releaseDevice());

    const SW = 256;
    const SH = 160;
    const SHOT: CameraData3D = { type: "perspective", position: [0, 1.4, 7], target: [0, 0.3, 0], fov: 40 };
    const FREE: CameraData3D = { type: "perspective", position: [-5, 3.2, 3.5], target: [0.4, 0, 0], fov: 55 };

    /** A sky, air, contact shadows, a shadow map, glass and a glossy floor: a pass of every kind that goes back from a pixel to the scene. */
    const stage = (camera: CameraData3D) => new Scene3D()
        .camera(camera)
        .environment(Env.shader("fn sky(dir: vec3f) -> vec3f { return mix(vec3f(0.5, 0.35, 0.2), vec3f(0.1, 0.3, 0.8), smoothstep(-0.4, 0.8, dir.y)) + 0.15 * dir.x; }", { background: true }))
        .fog(Fog.volume("fn medium(in: VolumeIn) -> Medium { var m = new_medium(in); m.density = 0.05 * exp(-max(in.world.y, 0.0)); m.albedo = vec3f(0.9); return m; }", { reach: 20 }))
        .shadows(true)
        .post([Post.ssao({ radius: 0.6 }), Post.ssr()])
        .light({ type: "directional", intensity: 2 }, { position: [3, 5, 2], shadow: true })
        .draw(new Graphics3D()
            .plane({ width: 12, height: 12, rotation: [-90, 0, 0], position: [0, -0.7, 0], fill: "#8a8f96", roughness: 0.3 })
            .box({ width: 1.2, height: 1.2, depth: 1.2, position: [-1.4, 0, 0], rotation: [0, 30, 0], fill: "#c9432f", roughness: 0.8 })
            .sphere({ radius: 0.8, position: [1.3, 0.1, 0.4], fill: "#ffffff", roughness: 0.1, transmission: 1, thickness: 0.4 } as never));

    function canvas() {
        const renderer = NativeRenderer.create(SW, SH);
        const backend = new WgpuBackend();
        backend.attach(renderer, renderer.memory, SW, SH);
        const ctx = new WgpuRenderContext(SW, SH, () => ({ width: 0, height: 0 }));
        /** `shift`: the projection moved by that many texels, as an averaged frame's subframes move it by parts of one. */
        const draw = (scene: Scene3D, shift?: [number, number]) => {
            ctx.execute(() => ctx.draw(new Graphics2D().rect({ width: SW, height: SH }).fill(scene)));
            for (const image of (ctx.doc as { images: Array<{ scene3d?: unknown; sample3d?: number[] }> }).images) {
                if (image.scene3d) image.sample3d = shift && [...shift, 0, 0, 0, 0];
            }
            backend.sync(ctx.doc);
            return backend.readPixels();
        };
        const shoot = (camera: CameraData3D, shift?: [number, number]) => draw(stage(camera), shift);
        return { draw, shoot, free: () => renderer.free() };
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
        const one = canvas();
        const shot = await one.shoot(SHOT);
        const free = await one.shoot(FREE);
        const again = await one.shoot(SHOT);
        one.free();
        const other = canvas();
        const fresh = await other.shoot(FREE);
        other.free();
        expect(difference(shot, free)).toBeGreaterThan(5);
        expect(difference(free, fresh)).toBe(0);
        expect(difference(shot, again)).toBe(0);
    });

    it("draws the same picture, moved, through an off-center projection", { timeout: 60_000 }, async () => {
        const one = canvas();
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
            return new Scene3D().camera(SHOT).light({ type: "ambient", intensity: 2 }).draw(g);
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
