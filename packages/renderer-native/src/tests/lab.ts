import { Env, Graphics2D, Graphics3D, Scene3D, type EnvironmentData3D, type Material3D } from "@motionscript/core";
import { NativeRenderer } from "../index.js";

/** One 3D scene drawn by this renderer from the page's side of it, to measure light on. */

// Read when the device is made: a pass is told by its time.
process.env.MS_GPU_TIMERS = "1";

/** The page's side, from the renderer's source; see gpu.test.ts. */
const source = (path: string) => import(/* @vite-ignore */ new URL(`../../../renderer/web/src/${path}`, import.meta.url).href);
const { WgpuBackend } = (await source("backend-wgpu.ts")) as { WgpuBackend: new () => { attach(renderer: unknown, memory: unknown, width: number, height: number): void; sync(doc: unknown): void; readPixels(): Promise<Uint8Array>; stats(): Record<string, number> } };
const { WgpuRenderContext } = (await source("adapter/context.ts")) as { WgpuRenderContext: new (width: number, height: number, measure: () => { width: number; height: number }) => { readonly doc: unknown; execute(callback: () => void): void; draw(g: Graphics2D): void } };

export const adapter = (() => {
    try {
        NativeRenderer.create(1, 1).free();
        return true;
    } catch {
        return false;
    }
})();

export type Rgb = [number, number, number];
export interface Panorama { width: number; height: number; data: Uint16Array; sun?: { direction: Rgb; color: Rgb } }

export const SIZE = 96;
const linear = (v: number) => (v <= 0.04045 * 255 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
const HALF: Record<number, number> = { 0: 0, 0.25: 0x3400, 0.5: 0x3800, 1: 0x3c00 };

/** A panorama of one colour, in values a half float has a short name for. */
export const flat = (rgb: Rgb, sun?: Panorama["sun"]): Panorama => ({ width: 8, height: 4, data: Uint16Array.from({ length: 128 }, (_, i) => (i % 4 === 3 ? 0x3c00 : HALF[rgb[i % 4]!]!)), sun });

export function lab() {
    const renderer = NativeRenderer.create(SIZE, SIZE);
    const backend = new WgpuBackend();
    backend.attach(renderer, renderer.memory, SIZE, SIZE);
    const ctx = new WgpuRenderContext(SIZE, SIZE, () => ({ width: 0, height: 0 }));
    /** `scene`'s pixels, first row at the top, and what the renderer holds after. */
    const draw = async (scene: Scene3D, pictures: Record<string, Panorama> = {}): Promise<Uint8Array> => {
        ctx.execute(() => ctx.draw(new Graphics2D().rect({ width: SIZE, height: SIZE }).fill(scene)));
        for (const image of (ctx.doc as { images: Array<{ scene3d?: unknown; links3d?: unknown }> }).images) {
            if (image.scene3d) image.links3d = { panorama: (e: EnvironmentData3D) => pictures[String(e.src)] ?? null };
        }
        backend.sync(ctx.doc);
        return backend.readPixels();
    };
    /** `g` filling the canvas, seen straight on without perspective, in plain colours. */
    const front = (g: Graphics3D, environment?: EnvironmentData3D): Scene3D => {
        const scene = new Scene3D().orthographic({ position: [0, 0, 10], target: [0, 0, 0], frustumHeight: 2 }).tone({ mapping: "none" });
        return (environment ? scene.environment(environment) : scene).draw(g);
    };
    /** The linear colour of a sphere of `material` where it faces each of `normals`. */
    const lit = async (environment: EnvironmentData3D, material: Material3D, normals: readonly Rgb[], pictures: Record<string, Panorama> = {}): Promise<Rgb[]> => {
        const px = await draw(front(new Graphics3D().sphere({ radius: 1, segments: 256, material }), environment), pictures);
        return normals.map(([x, y]) => {
            const at = (Math.floor((0.5 - y / 2) * SIZE) * SIZE + Math.floor((0.5 + x / 2) * SIZE)) * 4;
            return [linear(px[at]!), linear(px[at + 1]!), linear(px[at + 2]!)];
        });
    };
    /** The passes the last frame ran; none where they can't be timed. */
    const passes = () => (ctx.doc as { images: Array<{ id: number; scene3d?: unknown }> }).images.flatMap((image) => (image.scene3d ? renderer.scene3d_times(image.id).map((p) => p.pass) : []));
    return { draw, front, lit, passes, stats: () => backend.stats(), free: () => renderer.free() };
}

/** Normals through pixel centres, over the side of the sphere that is seen. */
export const NORMALS: Rgb[] = [-40, -28, -14, 0, 14, 28, 40].flatMap((i) => [-40, -28, -14, 0, 14, 28, 40].map((j): Rgb => {
    const x = (i + 0.5) / (SIZE / 2), y = (j + 0.5) / (SIZE / 2);
    return [x, y, Math.sqrt(Math.max(0, 1 - x * x - y * y))];
})).filter(([, , z]) => z > 0.3);

/** Light that is the same from everywhere. */
export const grey = (v: number) => Env.shader(`fn sky(dir: vec3f) -> vec3f { return vec3f(${v}); }`);
