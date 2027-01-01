// A user shader drawn outside any scene, by this renderer: a shader editor's
// live preview, a library's thumbnails, an assistant's preview frames. The
// same compile path and draw as a session's, so what an author sees here is
// what the canvas and an export show.

import { Env, Fog, Graphics3D, Light, Lighting, Mask, Mat, Post, resolveStroke, Scene3D, Tone } from "@motionscript/core";
import { drawRibbon } from "../adapter/brush/ribbon";
import { spines } from "../adapter/brush/spine";
import { WgpuBackend } from "../backend-wgpu";
import { loadRendererWasm } from "../device";
import { Doc, type ImageAsset, type Node, type Paint, PathBuilder } from "../doc";
import { packFill, type ShaderDiagnostic, type ShaderReport, type ShaderScope, validateShader as validate } from "../user-shaders";

export type { ShaderDiagnostic, ShaderField, ShaderReport, ShaderScope } from "../user-shaders";

/**
 * Validates a WGSL shader of any scope with naga (loading the renderer's WASM on
 * first use): diagnostics located in `source`, and the reflected `Params`.
 */
export async function validateShader(scope: ShaderScope, source: string, wasmUrl?: string | URL, textures?: readonly { name: string }[]): Promise<ShaderReport> {
    await loadRendererWasm(wasmUrl);
    return validate(scope, scope === "fill" || scope === "brush" ? packFill(source, textures) : source);
}

/**
 * What the renderer puts in front of an author's code, for an editor to show
 * (the real header also holds the renderer's own, `ms_`-prefixed, code).
 */
export const WGSL_PRELUDE: Record<ShaderScope, string> = {
    fill: `// Provided to every WGSL fill:
struct FillIn {
    uv: vec2f,     // 0–1 across the fill's box, y down
    local: vec2f,  // px from the box's top-left
    size: vec2f,   // the box, px
    time: f32,     // the node's elapsed seconds
    scale: f32,    // device px per px
}
var<uniform> u: Params;                 // your struct Params, if you declare one
fn sample_texture(uv: vec2f) -> vec4f   // the fill's first texture, premultiplied
fn sample_<name>(uv: vec2f) -> vec4f    // each of its textures, by name (up to four)

// You write:
fn fill(in: FillIn) -> vec4f            // premultiplied rgba, opacity not folded in
`,
    brush: `// Provided to every WGSL brush:
struct BrushIn {
    along: f32,     // 0-1 from the whole path's start to its end
    across: f32,    // -1 on the left of travel, 1 on the right; past them within the brush's reach
    distance: f32,  // px along the path; runs past 0 and length under a cap
    length: f32,    // the whole path, px
    width: f32,     // the stroke here, px
    pressure: f32,  // 0-1: the profile's width here, over the stroke's weight
    tilt: f32,      // 0-1: how far a stylus leant here, as a drawn stroke recorded it
    local: vec2f,   // px in the node's own space
    paint: vec4f,   // the stroke's fill at this pixel, premultiplied
    time: f32,      // the node's elapsed seconds
    scale: f32,     // device px per px
    seed: f32,
}
var<uniform> u: Params;                 // your struct Params, if you declare one
fn sample_<name>(uv: vec2f) -> vec4f    // each of the brush's textures, by name (up to four), premultiplied

// You write:
fn brush(in: BrushIn) -> vec4f          // premultiplied rgba; the edges at ±1 are anti-aliased where reach is 0
`,
    effect: `// Provided to every WGSL effect:
struct EffectIn {
    uv: vec2f,     // 0–1 across the node's box, y down
    px: vec2f,     // device px (what sample_src_px takes)
    local: vec2f,  // px from the box's top-left
    size: vec2f,   // the box, px
    time: f32,     // the node's elapsed seconds
    scale: f32,    // device px per px
    node: vec2f,      // 0–1 across the node's own box: turns and scales with it
    node_size: vec2f, // the node's own box, px
}
var<uniform> u: Params;                 // your struct Params, if you declare one
fn sample_src(uv: vec2f) -> vec4f       // the input at box uv: the node's layer, or the backdrop
fn sample_src_px(px: vec2f) -> vec4f    // the same at device px; clamped at the input's edge

// You write:
fn effect(in: EffectIn) -> vec4f        // premultiplied rgba
`,
    surface: `// Provided to every 3D surface:
struct SurfaceIn {
    world: vec3f, local: vec3f,         // the point in the world, and in the mesh before vertex moved it
    normal: vec3f, view: vec3f,         // world space; view points at the camera
    uv: vec2f, color: vec3f,
    screen: vec2f, pixel: vec2f,        // 0-1 across the viewport, y down; and in px
    depth: f32,                         // distance along the camera's axis
    time: f32, instance: u32, front: bool,
}
struct Surface { color: vec3f, alpha: f32, normal: vec3f, roughness: f32, metalness: f32, emission: vec3f }
struct VertexIn { position: vec3f, normal: vec3f, uv: vec2f, color: vec3f, time: f32, instance: u32, vertex: u32 }
struct Vertex { position: vec3f, normal: vec3f, uv: vec2f, color: vec3f }
struct Light { direction: vec3f, color: vec3f, shadow: f32 }
fn new_surface(in: SurfaceIn) -> Surface
fn new_vertex(in: VertexIn) -> Vertex
fn world_normal(n: vec3f) -> vec3f      // mesh space to world
fn view_normal(n: vec3f) -> vec3f       // world to camera: x right, y up
fn main_light(in: SurfaceIn) -> Light
fn light_at(world: vec3f) -> vec3f      // all the light at a point, shadowed
fn shadow_at(world: vec3f) -> f32
fn sky_light(dir: vec3f, roughness: f32) -> vec3f
fn scene_color(uv: vec2f) -> vec3f      // the opaque scene behind
fn scene_depth(uv: vec2f) -> f32
fn reflection(uv: vec2f) -> vec4f       // with mirror: true
fn billboard(corner: vec3f, center: vec3f, size: f32) -> vec3f
fn camera_position() -> vec3f
fn viewport() -> vec2f
fn to_screen(world: vec3f) -> vec2f
struct Traced {
    hit: bool, distance: f32,           // 1e9 with nothing hit
    position: vec3f, normal: vec3f,     // the normal towards where the ray came from
    front: bool,                        // false where it was met from inside
    color: vec3f, emission: vec3f,      // as the thing was given them
}
fn trace(origin: vec3f, dir: vec3f) -> Traced   // what stands that way; not in vertex

// You write one of these, and vertex if it moves:
fn bump_normal(in: SurfaceIn, height: f32) -> vec3f   // for s.normal: bumps of that height, in the scene's units
fn surface(in: SurfaceIn) -> Surface    // lit
fn shade(in: SurfaceIn) -> vec4f        // the final linear colour
fn vertex(in: VertexIn) -> Vertex
`,
    lighting: `// Provided to every lighting, beside all that a surface is, but for vertices:
struct Light {
    direction: vec3f,                   // towards it
    color: vec3f,                       // what gets here without shadows: 1 makes white as white as the page
    shadow: f32,                        // 0 in full shadow, 1 in none
}
fn light_count() -> u32                 // for \`fn lighting\`: the lights that reach here,
fn light_here(i: u32) -> Light          // and each of them

// You write either of the first two, or both, or the last:
fn respond(in: SurfaceIn, s: Surface, l: Light) -> vec3f        // what goes back of one light
fn bounce(in: SurfaceIn, s: Surface, around: vec3f) -> vec3f    // of the light from all around, white where around is 1
fn lighting(in: SurfaceIn, s: Surface, around: vec3f) -> vec3f  // of all of it
`,
    light: `// Provided to every light:
struct LightIn {
    world: vec3f,                       // the point it lights
    direction: vec3f, distance: f32,    // from there to the light; 0 off for a parallel one
    local: vec3f,                       // the point as the light sees it: x right, y up, z along where it is aimed
    color: vec3f,                       // what a spot like it gives there
    time: f32,
}
struct Light { direction: vec3f, color: vec3f, shadow: f32 }
struct ShadowIn {
    lit: f32,                           // 0 in full shadow, 1 in none
    world: vec3f, direction: vec3f, distance: f32, local: vec3f,
    screen: vec2f, pixel: vec2f, time: f32,
}
fn new_light(in: LightIn) -> Light      // that spot's
fn trace(origin: vec3f, dir: vec3f) -> Traced   // what stands that way, as a surface asks it

// You write either, or both:
fn light(in: LightIn) -> Light          // what gets to a point
fn shadow(in: ShadowIn) -> vec3f        // what is left of it there
`,
    mask: `// Provided to every mask, all that a surface is asked with but the light:
fn noise(p) -> f32                      // and all others of a surface's

// You write:
fn mask(in: SurfaceIn) -> f32           // how much of the layer there is, 0 to 1
`,
    tone: `// Provided to every tone curve:
struct ToneIn {
    color: vec3f,                       // linear light with the stage's exposure in it, as bright as it comes
    uv: vec2f, pixel: vec2f, time: f32,
}
fn new_tone(in: ToneIn) -> vec3f        // what a stage that says no curve has

// You write:
fn tone(in: ToneIn) -> vec3f            // linear, 1 the white of the page
`,
    volume: `// Provided to every volume:
struct VolumeIn { world: vec3f, local: vec3f, uvw: vec3f, time: f32 }
struct Medium { density: f32, albedo: vec3f, emission: vec3f, anisotropy: f32 }
fn new_medium(in: VolumeIn) -> Medium

// You write:
fn medium(in: VolumeIn) -> Medium
`,
    air: `// Provided to volumetric fog:
struct VolumeIn { world: vec3f, local: vec3f, uvw: vec3f, time: f32 }
struct Medium { density: f32, albedo: vec3f, emission: vec3f, anisotropy: f32 }
fn new_medium(in: VolumeIn) -> Medium

// You write:
fn medium(in: VolumeIn) -> Medium
`,
    sky: `// Provided to every sky:
fn time() -> f32

// You write:
fn sky(dir: vec3f) -> vec3f             // linear light from a direction
`,
    post: `// Provided to every post pass:
struct PostIn { uv: vec2f, pixel: vec2f, size: vec2f, time: f32, color: vec4f,
    normal: vec3f, object: u32, material: u32, shadow: f32, motion: vec2f, data: vec4f, world: vec3f }
fn scene_color(uv: vec2f) -> vec3f      // the pass before, linear
fn scene_depth(uv: vec2f) -> f32
fn scene_normal(uv: vec2f) -> vec3f     // which way it faces, in the world
fn scene_object(uv: vec2f) -> u32       // a number for each object, 0 for none
fn scene_material(uv: vec2f) -> u32     // one for each material and layer
fn scene_shadow(uv: vec2f) -> f32       // how much of the main light gets there
fn scene_motion(uv: vec2f) -> vec2f     // how far it moved since the frame before, in uv
fn scene_world(uv: vec2f) -> vec3f      // where in the scene it is, 100000 away for nothing
fn scene_data(uv: vec2f) -> vec4f       // what its surface or lighting passed on, 0 for nothing

// You write:
fn post(in: PostIn) -> vec4f            // linear, premultiplied
`,
    texel: `// Provided to every generated texture:
struct TexelIn { uv: vec2f, pixel: vec2u, size: vec2f, time: f32 }

// You write:
fn texel(in: TexelIn) -> vec4f
`,
    element: `// You write, for a computed buffer:
struct Element { position: vec3f, size: f32 }
fn element(i: u32, time: f32) -> Element
`,
    kernel: `// Provided to every kernel: each resource by name.
clock.time, clock.dt, clock.index, clock.seed
// a buffer x: x[i], and prev_x[i] from before this pass
// a grid x: load_x(id), sample_x(uv), store_x(id, value), size_x()

// You write:
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u)
`,
    draw: `// Provided to every raw draw: each resource by name (x[i], sample_x(uv)), and clock.

// You write:
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f
@fragment fn fs() -> @location(0) vec4f
`,
};

/** The scopes a preview draws: 2D's, and 3D's over a small scene of its own. */
export type ShaderPreviewScope = "fill" | "effect" | "brush" | "surface" | "lighting" | "light" | "mask" | "sky" | "air" | "post" | "tone";

export interface ShaderPreviewInput {
    scope: ShaderPreviewScope;
    source: string;
    /** `Params` values by member name. */
    uniforms: Record<string, number | readonly number[]>;
    /** Seconds (`in.time`). */
    time: number;
    /** Effects: run over what is beneath the shape (`mode: "backdrop"`) rather than the shape's own content. */
    backdrop?: boolean;
    /** Effects: how the output composites onto the input (core blend name); absent = replaces it. */
    blendMode?: string;
    /** Effects: px the effect may draw or read past the shape. Brushes: how far past the stroke's width one draws, as a multiple of it. */
    reach?: number;
    /** Effects: the whole frame (default), or an inset rounded rect so the untouched content shows around it. */
    frame?: "full" | "inset";
    /** The content underneath, cover-fitted, in place of the test pattern (or of nothing, under a fill). */
    image?: ImageBitmap | null;
    /** Before/after: left of `split × width` shows the content without the shader (a fill, an effect, a lighting, a light, fog, a post pass, a tone curve). */
    split?: number | null;
    /** A fill's, a brush's or a 3D shader's texture (`sample_texture`). */
    texture?: ImageBitmap | null;
    /** Brushes: the stroke's colour (default near black), and the brush's seed (default 1). */
    color?: readonly [number, number, number, number];
    seed?: number;
}

export interface ShaderStatus {
    state: "compiling" | "ready" | "failed" | "empty";
    /** naga's, then the browser's (`getCompilationInfo`). */
    diagnostics: ShaderDiagnostic[];
}

const INSET = 0.14;
const RADIUS = 0.06;
const INK: [number, number, number, number] = [0.137, 0.149, 0.169, 1];
/** Coral, green and sky: far apart in hue, so a channel split reads at every edge. */
const DISCS: [number, number, number][] = [[0.98, 0.45, 0.4], [0.35, 0.8, 0.5], [0.35, 0.65, 0.98]];

/**
 * One preview surface on its own WebGPU device. The canvas keeps the picture it
 * has while a program is compiling, and the last input is drawn by itself once
 * it is ready (`onDraw` says so).
 */
export class ShaderPreview {
    /** Called after a redraw the preview made by itself (a program became ready). */
    onDraw: (() => void) | null = null;
    private last: ShaderPreviewInput | null = null;
    /** Settles once the last input is drawn, while it isn't. */
    private drawn: Promise<void> | null = null;
    private images = new WeakMap<ImageBitmap, number>();
    private version = 0;
    private size = "";

    private constructor(private readonly backend: WgpuBackend, private readonly canvas: HTMLCanvasElement | OffscreenCanvas) {}

    static async create(canvas: HTMLCanvasElement | OffscreenCanvas, wasmUrl?: string | URL): Promise<ShaderPreview> {
        await loadRendererWasm(wasmUrl);
        const backend = new WgpuBackend();
        await backend.init(canvas as HTMLCanvasElement, Math.max(1, canvas.width), Math.max(1, canvas.height));
        backend.setOptions(false, false);
        backend.collectUnused = true;
        return new ShaderPreview(backend, canvas);
    }

    /** Draws `input` at the canvas's current size. */
    draw(input: ShaderPreviewInput): ShaderStatus {
        this.last = input;
        const w = Math.max(1, this.canvas.width), h = Math.max(1, this.canvas.height);
        if (this.size !== `${w}x${h}`) {
            this.backend.resize(w, h);
            this.size = `${w}x${h}`;
        }
        const doc = this.build(input, w, h);
        this.backend.sync(doc);
        const wait = this.backend.render();
        this.drawn = wait && wait.then(() => {
            if (this.last !== input) return;
            this.draw(input);
            if (!this.drawn) this.onDraw?.();
        });
        return this.status(input.scope, input.source);
    }

    /** Draws `input` once its program has compiled, and resolves to the frame (straight alpha). */
    async pixels(input: ShaderPreviewInput): Promise<ImageData> {
        this.draw(input);
        const px = await this.backend.readPixels();
        const w = Math.max(1, this.canvas.width), h = Math.max(1, this.canvas.height);
        const out = Uint8ClampedArray.from(px.subarray(0, w * h * 4));
        for (let i = 0; i < out.length; i += 4) {
            const a = out[i + 3];
            if (a === 0 || a === 255) continue;
            out[i] = (out[i] * 255) / a;
            out[i + 1] = (out[i + 1] * 255) / a;
            out[i + 2] = (out[i + 2] * 255) / a;
        }
        return new ImageData(out, w, h);
    }

    /** {@link pixels}, encoded. */
    async snapshot(input: ShaderPreviewInput, type = "image/png", quality?: number): Promise<Blob> {
        const image = await this.pixels(input);
        const out = new OffscreenCanvas(image.width, image.height);
        out.getContext("2d")!.putImageData(image, 0, 0);
        return out.convertToBlob({ type, quality });
    }

    /** Settles once the last input is drawn. */
    async whenReady(): Promise<void> {
        while (this.drawn) await this.drawn;
    }

    /** A program's state and diagnostics (compiling it if it is new). */
    status(scope: ShaderScope, source: string): ShaderStatus {
        if (!source.trim()) return { state: "empty", diagnostics: [] };
        const p = this.backend.shaders.program(scope, source);
        return { state: p.state, diagnostics: [...p.report.diagnostics, ...p.browser] };
    }

    destroy(): void {
        this.backend.destroy();
        this.last = null;
    }

    private build(input: ShaderPreviewInput, w: number, h: number): Doc {
        const doc = new Doc(w, h, [0, 0, 0, 0]);
        const root = doc.root;
        const content = (parent: Node) => (input.image ? this.cover(doc, parent, input.image, w, h) : pattern(doc, parent, w, h));
        const split = input.split == null ? 0 : Math.min(1, Math.max(0, input.split)) * w;
        if (input.scope === "fill") {
            if (input.image) content(root);
            const paint: Paint = {
                kind: "shader", source: input.source, uniforms: input.uniforms as Record<string, number | number[]>,
                box: [0, 0, w, h], time: input.time, ...(input.texture ? { texture: this.asset(doc, input.texture) } : {}),
            };
            const host = split > 0 ? doc.group(root, { clip: { x: split, y: 0, w: w - split, h, r: 0 } }) : root;
            doc.rect(host, { w, h, fill: paint });
            return doc;
        }
        if (input.scope === "brush") {
            if (input.image) content(root);
            this.stroke(doc, root, input, w, h);
            return doc;
        }
        if (input.scope !== "effect") {
            const draws = ["lighting", "light", "air", "post", "tone"].includes(input.scope) ? split : 0;
            if (draws > 0) this.scene(doc, root, input, w, h, false);
            this.scene(doc, draws > 0 ? doc.group(root, { clip: { x: draws, y: 0, w: w - draws, h, r: 0 } }) : root, input, w, h, true);
            return doc;
        }
        content(root);
        const short = Math.min(w, h);
        const inset = input.frame === "inset";
        const m = inset ? short * INSET : 0;
        const box = { x: m, y: m, w: w - 2 * m, h: h - 2 * m, r: inset ? short * RADIUS : 0 };
        const effect = {
            type: "shader", language: "wgsl", source: input.source, uniforms: input.uniforms,
            mode: input.backdrop ? "backdrop" : "foreground",
            ...(input.blendMode && !input.backdrop ? { blendMode: input.blendMode } : {}),
            ...(input.reach ? { reach: input.reach } : {}),
        };
        const host = split > 0 ? doc.group(root, { clip: { x: split, y: 0, w: w - split, h, r: 0 } }) : root;
        const effectBox: [number, number, number, number] = [box.x, box.y, box.w, box.h];
        if (input.backdrop) {
            doc.rect(host, { transform: [1, 0, 0, 1, box.x, box.y], w: box.w, h: box.h, radii: [box.r, box.r, box.r, box.r], effects: [effect], effectBox: [0, 0, box.w, box.h], effectTime: input.time });
        } else {
            const g = doc.group(host, { clip: box, effects: [effect], effectBox, effectTime: input.time });
            content(g);
        }
        return doc;
    }

    /** A brush's stroke: an S across the frame, tapered, so a brush shows what it does with pressure. */
    private stroke(doc: Doc, parent: Node, input: ShaderPreviewInput, w: number, h: number): void {
        const weight = Math.min(h * 0.42, w * 0.3);
        const path = new PathBuilder().moveTo(w * 0.12, h * 0.6)
            .cubicTo(w * 0.32, h * 0.05, w * 0.5, h * 0.3, w * 0.56, h * 0.55)
            .cubicTo(w * 0.64, h * 0.85, w * 0.8, h * 0.8, w * 0.88, h * 0.36).build();
        const stroke = resolveStroke({ weight, fill: "black", cap: "round", profile: [0.5, 1, 0.8, 0.4] });
        const texture = input.texture ? this.asset(doc, input.texture) : null;
        drawRibbon({
            doc, parent, stroke, weight, spines: spines(path, stroke, { weight, scale: 1 }),
            brush: {
                type: "shader", source: input.source, uniforms: input.uniforms as Record<string, number | number[]>,
                textures: texture ? [{ name: "texture", src: "texture" }] : [], reach: input.reach ?? 0, seed: input.seed ?? 1, boil: 0,
            },
            paint: { kind: "solid", color: [...(input.color ?? INK)] as [number, number, number, number] },
            seed: input.seed ?? 1, time: input.time, scale: 1, image: () => texture, missing: new Set(),
        });
    }

    /** A 3D shader's scene: a surface on a ball, a mask with its layer on one, a sky behind a mirror ball, a lighting, a light, fog, a post pass and a tone curve over a still life. */
    private scene(doc: Doc, parent: Node, input: ShaderPreviewInput, w: number, h: number, applied: boolean): void {
        const scene = new Scene3D();
        scene.elapsed = input.time;
        const g3 = new Graphics3D();
        const texture = input.texture ? this.asset(doc, input.texture) : null;
        const options = { uniforms: input.uniforms as Record<string, number | number[]>, ...(texture ? { textures: { texture: "texture" } } : {}) };
        const source = applied && input.source.trim() ? input.source : null;
        if (input.scope === "surface") {
            scene.perspective({ orbit: 60, elevation: 12, distance: 3.3, fov: 40 });
            scene.environment(Env.studio({ intensity: 0.6 }));
            if (source !== null) g3.sphere({ radius: 1, segments: [96, 64], material: Mat.shader(source, options) });
        } else if (input.scope === "mask") {
            scene.perspective({ orbit: 60, elevation: 12, distance: 3.3, fov: 40 });
            scene.environment(Env.studio({ intensity: 0.6 }));
            const layers = source === null ? [] : [{ mask: Mask.shader(source, options), material: { fill: "#d9694f", roughness: 0.6 } }];
            g3.sphere({ radius: 1, segments: [96, 64], material: Mat.lit({ fill: "#e8e6e1", roughness: 0.5, layers }) });
        } else if (input.scope === "sky") {
            scene.perspective({ orbit: 80, elevation: -6, distance: 4, fov: 62 });
            if (source !== null) scene.environment(Env.shader(source, { ...options, background: true }));
            g3.sphere({ radius: 0.8, segments: [64, 48], fill: "#ffffff", roughness: 0.04, metalness: 1 });
        } else {
            scene.perspective({ orbit: 58, elevation: 20, distance: 7.2, fov: 42, target: [0, 0.5, 0] });
            scene.shadows({ quality: "medium" });
            scene.environment(Env.studio({ intensity: 0.35 }));
            g3.plane({ width: 40, height: 40, fill: "#6d7077", roughness: 0.9, rotation: [-90, 0, 0] });
            g3.box({ width: 1.3, height: 1.3, depth: 1.3, fill: "#d9694f", roughness: 0.5, position: [-1.5, 0.65, 0.4], rotation: [0, 25, 0] });
            g3.sphere({ radius: 0.8, segments: [48, 32], fill: "#5b84d8", roughness: 0.25, position: [0.5, 0.8, -0.6] });
            g3.cone({ radius: 0.6, height: 1.6, segments: [48, 1], fill: "#e3b04b", roughness: 0.6, position: [1.9, 0.8, 0.9] });
            g3.sphere({ radius: 0.28, segments: [32, 24], fill: "#ffffff", emission: "#ffe9c4", emissionStrength: 3, position: [-0.2, 0.28, 1.5] });
            if (source !== null) {
                if (input.scope === "lighting") scene.lighting(Lighting.shader(source, options));
                else if (input.scope === "light") scene.light(Light.shader(source, { ...options, position: [-3, 5, 3.5], target: [0, 0.4, 0], angle: 40 }));
                else if (input.scope === "air") scene.fog(Fog.volume(source, { ...options, reach: 24 }));
                else if (input.scope === "tone") scene.tone({ mapping: Tone.shader(source, options) });
                else scene.post([Post.shader(source, options)]);
            }
        }
        scene.draw(g3);
        scene.light({ type: "ambient", intensity: 0.1 });
        if (input.scope !== "light") scene.light({ type: "sun", temperature: 5600, intensity: 0.8, orbit: 39, elevation: 48 });
        scene.light({ type: "sun", color: "#b9ccff", intensity: 0.2, orbit: 219, elevation: 17, shadow: false });
        const images: Record<string, ImageAsset> = texture ? { texture } : {};
        const asset = doc.addScene3D(scene, w, h, { images, surfaces: new Map() });
        asset.scale3d = 1;
        asset.version = ++this.version;
        doc.rect(parent, { w, h, fill: { kind: "image", image: asset, box: [0, 0, w, h], fit: "stretch" } });
    }

    private asset(doc: Doc, bitmap: ImageBitmap) {
        const a = doc.addImage(bitmap, bitmap.width, bitmap.height, { mipmaps: false });
        let v = this.images.get(bitmap);
        if (v === undefined) this.images.set(bitmap, (v = ++this.version));
        a.version = v;
        return a;
    }

    private cover(doc: Doc, parent: Node, bitmap: ImageBitmap, w: number, h: number) {
        doc.rect(parent, { w, h, fill: { kind: "image", image: this.asset(doc, bitmap), fit: "fill", box: [0, 0, w, h] } });
    }
}

/**
 * The ruled test pattern an effect is previewed over: a wash with a grid and
 * three saturated discs inside a white ring, because an effect is invisible on
 * a smooth field.
 */
function pattern(doc: Doc, parent: Node, w: number, h: number) {
    doc.rect(parent, { w, h, fill: { kind: "linear", from: [0, 0], to: [w, h], stops: [{ offset: 0, color: [0.16, 0.2, 0.42, 1] }, { offset: 1, color: [0.55, 0.25, 0.45, 1] }] } });
    const short = Math.min(w, h);
    const step = Math.max(12, Math.round(short / 12));
    const line = { kind: "solid" as const, color: [1, 1, 1, 0.3] as [number, number, number, number] };
    for (let x = step; x < w; x += step) doc.rect(parent, { transform: [1, 0, 0, 1, x - 0.5, 0], w: 1, h, fill: line });
    for (let y = step; y < h; y += step) doc.rect(parent, { transform: [1, 0, 0, 1, 0, y - 0.5], w, h: 1, fill: line });
    const cx = w / 2, cy = h / 2, r = short * 0.1;
    DISCS.forEach((c, i) => {
        const a = -Math.PI / 2 + (i * 2 * Math.PI) / DISCS.length;
        const x = cx + Math.cos(a) * short * 0.17, y = cy + Math.sin(a) * short * 0.17;
        doc.ellipse(parent, { transform: [1, 0, 0, 1, x - r, y - r], w: 2 * r, h: 2 * r, fill: { kind: "solid", color: [...c, 1] } });
    });
    const ring = short * 0.3;
    doc.ellipse(parent, { transform: [1, 0, 0, 1, cx - ring, cy - ring], w: 2 * ring, h: 2 * ring, stroke: { paint: { kind: "solid", color: [1, 1, 1, 0.85] }, width: Math.max(1.5, short / 90) } });
}
