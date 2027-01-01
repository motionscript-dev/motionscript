import { Env, Fills, Graphics2D, Graphics3D, looksOf3D, Scene3D, type DataTexture3D, type EnvironmentData3D, type Material3D, type OutlineDraw, type RenderIssue, type RenderSurface, type Subframe } from "@motionscript/core";
import { buildSolid, NativeRenderer } from "../index.js";

/** One 3D scene drawn by this renderer from the page's side of it, to measure light on. */

// Read when the device is made: a pass is told by its time.
process.env.MS_GPU_TIMERS = "1";

/** The page's side, from the renderer's source; see gpu.test.ts. */
const source = (path: string) => import(/* @vite-ignore */ new URL(`../../../renderer/web/src/${path}`, import.meta.url).href);
const { WgpuBackend } = (await source("backend-wgpu.ts")) as { WgpuBackend: new () => { attach(renderer: unknown, memory: unknown, width: number, height: number): void; sync(doc: unknown): void; prepare3d(look: object): Promise<void>; readPixels(): Promise<Uint8Array>; materialAt(id: number, u: number, v: number, reach?: number): Promise<Place | null>; stats(): Record<string, number>; shaderIssues3d(): RenderIssue[] } };
const { readLook3D } = (await source("r3d/looks.ts")) as { readLook3D(look: object): object };
const { SolidStore } = (await source("r3d/solid-store.ts")) as { SolidStore: new (host: object) => { begin(): void } };
const { readGltf } = (await source("r3d/gltf.ts")) as { readGltf(file: Uint8Array, from: object): Promise<unknown> };
const { WgpuRenderContext } = (await source("adapter/context.ts")) as { WgpuRenderContext: new (width: number, height: number, measure: () => { width: number; height: number }) => { rays: RenderSurface["rays"]; readonly doc: unknown; readonly images: Map<string, Loaded>; pixelRatio: number; execute(callback: () => void): void; markMaterial(mark: object | null): void; outlineNodes(outlines: readonly OutlineDraw[]): void; draw(g: Graphics2D): void } };

export const adapter = (() => {
    try {
        NativeRenderer.create(1, 1).free();
        return true;
    } catch {
        return false;
    }
})();

export type Rgb = [number, number, number];
/** A material as the page names it: the node that drew it, its part and which layer. */
export interface Place { nodeId: string; part?: string; layer: number | null; at?: { x: number; y: number; z: number } }
/** A picture file as a storage adapter holds it once it is decoded. */
export interface Loaded { bitmap: { width: number; height: number; data: Uint8Array }; bytes: Uint8Array; width: number; height: number }
export interface Panorama { width: number; height: number; data: Uint16Array; sun?: { direction: Rgb; color: Rgb } }

export const SIZE = 96;
export const linear = (v: number) => (v <= 0.04045 * 255 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
const HALF: Record<number, number> = { 0: 0, 0.25: 0x3400, 0.5: 0x3800, 1: 0x3c00 };

/** A panorama of one colour, in values a half float has a short name for. */
export const flat = (rgb: Rgb, sun?: Panorama["sun"]): Panorama => ({ width: 8, height: 4, data: Uint16Array.from({ length: 128 }, (_, i) => (i % 4 === 3 ? 0x3c00 : HALF[rgb[i % 4]!]!)), sun });

/** A picture that has a value of `of` (0-255) at each texel, first row at the bottom. */
export const picture = (size: number, of: (x: number, y: number) => readonly [number, number, number], more: Partial<DataTexture3D> = {}): DataTexture3D => ({
    width: size, height: size, wrapS: "repeat", wrapT: "repeat", ...more,
    data: Uint8Array.from(Array.from({ length: size * size }, (_, i) => [...of(i % size, Math.floor(i / size)), 255]).flat()),
});

/** A picture file of one colour (0-255). */
export const loaded = (size: number, [r, g, b]: Rgb): Loaded => ({
    bitmap: { width: size, height: size, data: Uint8Array.from({ length: size * size * 4 }, (_, i) => [r, g, b, 255][i % 4]!) }, bytes: new Uint8Array(0), width: size, height: size,
});

export const most = (a: Uint8Array, b: Uint8Array) => a.reduce((worst, v, i) => Math.max(worst, Math.abs(v - b[i]!)), 0);

/** A model file with its data in it. Its pictures are those of the lab under what they say their type is. */
export const model = (file: object): Promise<unknown> => readGltf(new TextEncoder().encode(JSON.stringify(file)), { file: async () => new Uint8Array(0), image: async (_: number, __: Uint8Array, type: string) => type });

/** A model file of flat boards 2 x 2 m, side by side: each `stored` that many times as big, under a node that shrinks it back. `morph`: with a target half in, or one all in that moves it so far along z. */
export function boards(...all: { name: string; stored?: number; uv?: boolean; morph?: boolean | number }[]): Promise<unknown> {
    const buffers: Buffer[] = [], bufferViews: object[] = [], accessors: object[] = [];
    let end = 0;
    const accessor = (data: Float32Array | Uint16Array, type: "SCALAR" | "VEC2" | "VEC3") => {
        const bytes = Buffer.from(data.buffer);
        bufferViews.push({ buffer: 0, byteOffset: end, byteLength: bytes.length });
        buffers.push(bytes);
        end += bytes.length;
        return accessors.push({ bufferView: bufferViews.length - 1, componentType: data instanceof Uint16Array ? 5123 : 5126, count: data.length / { SCALAR: 1, VEC2: 2, VEC3: 3 }[type], type }) - 1;
    };
    const meshes = all.map(({ stored = 1, uv = true, morph }, i) => ({
        ...(morph && { weights: [morph === true ? 0.5 : 1] }),
        primitives: [{
            attributes: {
                POSITION: accessor(Float32Array.from([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0].map((v) => v * stored)), "VEC3"),
                NORMAL: accessor(Float32Array.from([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]), "VEC3"),
                ...(uv && { TEXCOORD_0: accessor(Float32Array.from([0, 1, 1, 1, 1, 0, 0, 0]), "VEC2") }),
            },
            indices: accessor(Uint16Array.from([0, 1, 2, 0, 2, 3]), "SCALAR"),
            ...(morph && { targets: [{ POSITION: accessor(Float32Array.from({ length: 12 }, (_, i) => (i % 3 === 2 ? Number(morph === true ? 0 : morph) * stored : 0)), "VEC3") }] }),
            material: i,
        }],
    }));
    const file = {
        asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: all.map((_, i) => i) }], materials: all.map(({ name }) => ({ name })), meshes, accessors, bufferViews,
        nodes: all.map(({ stored = 1 }, i) => ({ mesh: i, translation: [(i - (all.length - 1) / 2) * 2, 0, 0], scale: [1 / stored, 1 / stored, 1 / stored] })),
        buffers: [{ byteLength: end, uri: `data:application/octet-stream;base64,${Buffer.concat(buffers).toString("base64")}` }],
    };
    return model(file);
}

/** `size`: how many pixels its square canvas is on a side. `page`: what is painted under the scene. `drawn`: how many times as large it is drawn, as for an export. */
export function lab(size = SIZE, page?: string, drawn = 1, antialias = true) {
    const renderer = NativeRenderer.create(size * drawn, size * drawn);
    const backend = new WgpuBackend();
    backend.attach(renderer, renderer.memory, size * drawn, size * drawn);
    const ctx = new WgpuRenderContext(size, size, () => ({ width: 0, height: 0 }));
    ctx.pixelRatio = drawn;
    const solids = new SolidStore({ letters: () => null, playing: () => false, build: buildSolid });
    /** `scene`'s pixels, first row at the top, and what the renderer holds after. `sample`: as one subframe of a sampled frame of `of` draws it. `motion`: what it is smeared from. */
    const draw = async (scene: Scene3D, pictures: Record<string, Panorama> = {}, model?: unknown, sample?: Subframe, of = 64, motion?: { before: Scene3D; blur: object; share: number }): Promise<Uint8Array> => {
        ctx.execute(() => {
            if (page) ctx.draw(new Graphics2D().rect({ width: size, height: size }).fill(page));
            ctx.draw(new Graphics2D().rect({ width: size, height: size }).fill(antialias ? scene : Fills.canvas3D(scene, { antialias })));
        });
        for (const image of (ctx.doc as { images: Array<{ scene3d?: unknown; links3d?: unknown; sample3d?: number[]; motion3d?: object }> }).images) {
            if (image.scene3d && motion) image.motion3d = motion;
            if (image.scene3d && sample) image.sample3d = [sample.jitterX, sample.jitterY, sample.lensX, sample.lensY, sample.lightX, sample.lightY, 1 / Math.sqrt(of)];
            if (image.scene3d) image.links3d = { ...(image.links3d as object), panorama: (e: EnvironmentData3D) => pictures[String(e.src)] ?? null, model: () => model ?? null, solids };
        }
        solids.begin();
        backend.sync(ctx.doc);
        return backend.readPixels();
    };
    /** A frame with no 3D scene in it. */
    const flat = async (...drawings: Graphics2D[]): Promise<Uint8Array> => {
        ctx.execute(() => drawings.forEach((g) => ctx.draw(g)));
        backend.sync(ctx.doc);
        return backend.readPixels();
    };
    /** Compiles what `scene` draws, as a clip does ahead of it. */
    const ahead = async (scene: Scene3D) => { for (const look of looksOf3D(scene)) backend.prepare3d(readLook3D(look)); await Promise.resolve(); };
    /** `g` filling the canvas, seen straight on without perspective, in plain colours. */
    const front = (g: Graphics3D, environment?: EnvironmentData3D, distance = 10): Scene3D => {
        const scene = new Scene3D().orthographic({ position: [0, 0, distance], target: [0, 0, 0], frustumHeight: 2 }).tone({ mapping: null });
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
    /** Which material shows at `u`, `v` of the scene last drawn, or nearest within `reach` px. */
    const at = (u: number, v: number, reach?: number) => backend.materialAt((ctx.doc as { images: Array<{ id: number; scene3d?: unknown }> }).images.find((image) => image.scene3d)!.id, u, v, reach);
    /** How much of what scenes ask of rays the next frames do. */
    const preview = (rays: RenderSurface["rays"]) => { ctx.rays = rays; };
    return { images: ctx.images, draw, at, preview, mark: (mark: (Omit<Place, "at"> & { color: string }) | null) => ctx.markMaterial(mark), outline: (outlines: readonly OutlineDraw[]) => ctx.outlineNodes(outlines), flat, ahead, front, lit, passes, stats: () => backend.stats(), issues: () => backend.shaderIssues3d(), free: () => renderer.free() };
}

/** Normals through pixel centres, over the side of the sphere that is seen. */
export const NORMALS: Rgb[] = [-40, -28, -14, 0, 14, 28, 40].flatMap((i) => [-40, -28, -14, 0, 14, 28, 40].map((j): Rgb => {
    const x = (i + 0.5) / (SIZE / 2), y = (j + 0.5) / (SIZE / 2);
    return [x, y, Math.sqrt(Math.max(0, 1 - x * x - y * y))];
})).filter(([, , z]) => z > 0.3);

/** Where a sun that shines from `at` toward the origin stands. */
export const sunAt = ([x, y, z]: Rgb) => ({ orbit: (Math.atan2(z, x) * 180) / Math.PI, elevation: (Math.atan2(y, Math.hypot(x, z)) * 180) / Math.PI });

/** Light that is the same from everywhere. */
export const grey = (v: number) => Env.shader(`fn sky(dir: vec3f) -> vec3f { return vec3f(${v}); }`);
