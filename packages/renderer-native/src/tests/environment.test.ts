import { describe, expect, it } from "vitest";
import { Env, Graphics2D, Graphics3D, Mat, Scene3D, type EnvironmentData3D, type Material3D } from "@motionscript/core";
import { NativeRenderer } from "../index.js";

/** What environments light: measured on a sphere that fills the canvas, seen straight on without perspective. */

/** The page's side, from the renderer's source; see gpu.test.ts. */
const source = (path: string) => import(/* @vite-ignore */ new URL(`../../../renderer/web/src/${path}`, import.meta.url).href);
const { WgpuBackend } = (await source("backend-wgpu.ts")) as { WgpuBackend: new () => { attach(renderer: unknown, memory: unknown, width: number, height: number): void; sync(doc: unknown): void; readPixels(): Promise<Uint8Array> } };
const { WgpuRenderContext } = (await source("adapter/context.ts")) as { WgpuRenderContext: new (width: number, height: number, measure: () => { width: number; height: number }) => { readonly doc: unknown; execute(callback: () => void): void; draw(g: Graphics2D): void } };

const adapter = (() => {
    try {
        NativeRenderer.create(1, 1).free();
        return true;
    } catch {
        return false;
    }
})();

type Rgb = [number, number, number];
interface Panorama { width: number; height: number; data: Uint16Array; sun?: { direction: Rgb; color: Rgb } }

const SIZE = 96;
const linear = (v: number) => (v <= 0.04045 * 255 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
const HALF: Record<number, number> = { 0: 0, 0.25: 0x3400, 0.5: 0x3800, 1: 0x3c00 };

/** A panorama of one colour, in values a half float has a short name for. */
const flat = (rgb: Rgb, sun?: Panorama["sun"]): Panorama => ({ width: 8, height: 4, data: Uint16Array.from({ length: 128 }, (_, i) => (i % 4 === 3 ? 0x3c00 : HALF[rgb[i % 4]!]!)), sun });

function lab() {
    const renderer = NativeRenderer.create(SIZE, SIZE);
    const backend = new WgpuBackend();
    backend.attach(renderer, renderer.memory, SIZE, SIZE);
    const ctx = new WgpuRenderContext(SIZE, SIZE, () => ({ width: 0, height: 0 }));
    /** The linear colour of a sphere of `material` where it faces each of `normals`. */
    const lit = async (environment: EnvironmentData3D, material: Material3D, normals: readonly Rgb[], pictures: Record<string, Panorama> = {}): Promise<Rgb[]> => {
        const scene = new Scene3D()
            .orthographic({ position: [0, 0, 10], target: [0, 0, 0], frustumHeight: 2 })
            .tone({ mapping: "none" })
            .environment(environment)
            .draw(new Graphics3D().sphere({ radius: 1, segments: 256, material }));
        ctx.execute(() => ctx.draw(new Graphics2D().rect({ width: SIZE, height: SIZE }).fill(scene)));
        for (const image of (ctx.doc as { images: Array<{ scene3d?: unknown; links3d?: unknown }> }).images) {
            if (image.scene3d) image.links3d = { panorama: (e: EnvironmentData3D) => pictures[String(e.src)] ?? null };
        }
        backend.sync(ctx.doc);
        const px = await backend.readPixels();
        return normals.map(([x, y]) => {
            const at = (Math.floor((0.5 - y / 2) * SIZE) * SIZE + Math.floor((0.5 + x / 2) * SIZE)) * 4;
            return [linear(px[at]!), linear(px[at + 1]!), linear(px[at + 2]!)];
        });
    };
    return { lit, free: () => renderer.free() };
}

/** Normals through pixel centres, over the side of the sphere that is seen. */
const NORMALS: Rgb[] = [-40, -28, -14, 0, 14, 28, 40].flatMap((i) => [-40, -28, -14, 0, 14, 28, 40].map((j): Rgb => {
    const x = (i + 0.5) / (SIZE / 2), y = (j + 0.5) / (SIZE / 2);
    return [x, y, Math.sqrt(Math.max(0, 1 - x * x - y * y))];
})).filter(([, , z]) => z > 0.3);

const grey = (v: number) => Env.shader(`fn sky(dir: vec3f) -> vec3f { return vec3f(${v}); }`);

describe.skipIf(!adapter)("an environment", () => {
    it("keeps a white sphere in even light evenly white, at every roughness", { timeout: 60_000 }, async () => {
        const one = lab();
        for (const metalness of [0, 1]) {
            for (const roughness of [0, 0.1, 0.25, 0.5, 0.75, 1]) {
                for (const [r, g, b] of await one.lit(grey(0.5), Mat.standard({ color: "#ffffff", metalness, roughness }), NORMALS)) {
                    for (const v of [r, g, b]) expect(Math.abs(v - 0.5), `${v}, metalness ${metalness}, roughness ${roughness}`).toBeLessThan(0.02);
                }
            }
        }
        one.free();
    });

    it("lights a matt surface as adding up all of its light would, turned and dimmed with it", { timeout: 60_000 }, async () => {
        const one = lab();
        // A broad warm light over a blue sky and a dark floor.
        const key: Rgb = [-0.6, 0.6, Math.sqrt(1 - 0.72)];
        const sky = ([x, y, z]: Rgb): Rgb => {
            const up = 0.5 + 0.5 * y, k = Math.max(0, x * key[0] + y * key[1] + z * key[2]) ** 6;
            return [0.1 + 0.1 * up + 1.2 * k, 0.1 + 0.25 * up + k, 0.08 + 0.5 * up + 0.7 * k];
        };
        const wgsl = `fn sky(d: vec3f) -> vec3f { let up = 0.5 + 0.5 * d.y; let k = pow(max(dot(d, vec3f(${key.join(", ")})), 0.0), 6.0); return vec3f(0.1 + 0.1 * up + 1.2 * k, 0.1 + 0.25 * up + k, 0.08 + 0.5 * up + 0.7 * k); }`;
        const summed = (n: Rgb): Rgb => {
            const sum: Rgb = [0, 0, 0], rows = 90;
            for (let i = 0; i < rows; i++) for (let j = 0; j < rows * 2; j++) {
                const t = ((i + 0.5) / rows) * Math.PI, p = ((j + 0.5) / rows) * Math.PI, d: Rgb = [Math.sin(t) * Math.cos(p), Math.cos(t), Math.sin(t) * Math.sin(p)];
                const w = Math.max(0, d[0] * n[0] + d[1] * n[1] + d[2] * n[2]) * Math.sin(t) * (Math.PI / rows) ** 2 / Math.PI;
                sky(d).forEach((v, c) => (sum[c]! += v * w));
            }
            return sum;
        };
        const matt = Mat.lambert({ color: "#ffffff" });
        const [plain, turned] = [await one.lit(Env.shader(wgsl), matt, NORMALS), await one.lit({ ...Env.shader(wgsl), rotation: [0, 90, 0], intensity: 0.5 }, matt, NORMALS)];
        NORMALS.forEach((n, i) => {
            summed(n).forEach((v, c) => expect(plain[i]![c]! / v, `at ${n}`).toBeCloseTo(1, 1.2));
            // A quarter turn brings what was at +X to the back.
            summed([-n[2], n[1], n[0]]).forEach((v, c) => expect((turned[i]![c]! * 2) / v, `turned, at ${n}`).toBeCloseTo(1, 1.2));
        });
        one.free();
    });

    it("never lights with less than nothing, beside one small bright light", { timeout: 60_000 }, async () => {
        const one = lab();
        const spot = Env.studio({ floor: "#000000", backdrop: "#000000", panels: [{ position: [0, 0, 5], width: 0.8, height: 0.8, intensity: 60 }] });
        const seen = (await one.lit(spot, Mat.lambert({ color: "#ffffff" }), NORMALS)).map(([r]) => r);
        const lit = (n: Rgb) => seen[NORMALS.indexOf(n)]!;
        // It falls away from the light, without a dark ring and a brighter edge past it.
        const outward = NORMALS.filter(([x, y]) => x > 0 && Math.abs(y) < 0.02);
        for (let i = 1; i < outward.length; i++) expect(lit(outward[i]!)).toBeLessThanOrEqual(lit(outward[i - 1]!) + 0.004);
        one.free();
    });

    it("gives way to another evenly, and lights with it alone in the end", { timeout: 60_000 }, async () => {
        const one = lab();
        const a: EnvironmentData3D = { src: "a", intensity: 1 }, b: EnvironmentData3D = { src: "b", intensity: 0.5 };
        const pictures = { a: flat([0.25, 0, 0]), b: flat([0, 1, 0]) };
        for (const material of [Mat.lambert({ color: "#ffffff" }), Mat.standard({ color: "#ffffff", metalness: 1, roughness: 0.4 })]) {
            for (const amount of [0, 0.25, 0.5, 1]) {
                const [[r, g, blue]] = (await one.lit({ ...b, blend: { from: a, amount } }, material, [[0.01, 0.01, 1]], pictures)) as [Rgb];
                expect([r, g, blue].map((v, c) => Math.abs(v - [0.25 * (1 - amount), 0.5 * amount, 0][c]!) < 0.01), `${[r, g, blue]} at ${amount}`).toEqual([true, true, true]);
            }
        }
        one.free();
    });

    it("lights from where the picture's sun was, turned and dimmed with it", { timeout: 60_000 }, async () => {
        const one = lab();
        const pictures = { sky: flat([0, 0, 0], { direction: [1, 0, 0], color: [1.5, 0.75, 0] }) };
        const matt = Mat.lambert({ color: "#ffffff" }), front: Rgb = [0.01, 0.01, 1], right: Rgb = [0.9, 0.01, 0.43];
        const at = (rotation: number, intensity = 1) => one.lit({ src: "sky", sun: true, intensity, rotation: [0, rotation, 0] }, matt, [front, right], pictures) as Promise<[Rgb, Rgb]>;
        const [away, facing] = await at(0);
        expect(away[0]).toBeLessThan(0.02);
        expect(facing[0]).toBeCloseTo((1.5 * 0.9) / Math.PI, 1.5);
        expect(facing[0] / facing[1]).toBeCloseTo(2, 1);
        // To the camera's side.
        const [ahead] = await at(-90);
        expect(ahead[0]).toBeCloseTo(1.5 / Math.PI, 1.5);
        expect((await at(-90, 0.5))[0][0]).toBeCloseTo(0.75 / Math.PI, 1.5);
        one.free();
    });
});
