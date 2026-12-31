/* tslint:disable */
/* eslint-disable */

export class MsText {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Glyph outline → `[verbCount, verbs…, x0, y0, x1, y1, …]` in px, y down.
     */
    glyph_path(font: number, glyph: number, size: number, weight: number): Float32Array;
    /**
     * Paragraph layout in paragraph space; see [`encode`]. `align`: 0 left,
     * 1 right, 2 center, 3 justify, 4 start, 5 end. `max_width <= 0` = no wrap.
     */
    layout(text: string, runs: Float32Array | number[], families: string, line_height: number, align: number, max_width: number, box_width: number): Float32Array;
    /**
     * `measureText` → `[width, height]`.
     */
    measure_text(text: string, size: number, family: string, weight: number, letter_spacing: number, slant: number): Float32Array;
    constructor();
    /**
     * Registers font bytes under `family`; returns the font id, or -1.
     */
    register_font(bytes: Uint8Array | number[], family: string): number;
    set_default_fallbacks(ids: Uint32Array | number[]): void;
    set_family_fallbacks(family: string, ids: Uint32Array | number[]): void;
    /**
     * `layoutTextBlock` → `[width, height, lineCount, per line: start, end,
     * top, bottom, caretCount, carets…]`, or empty for no layout.
     * `font_size` NaN = autofit. `valign`: 0 top, 1 center, 2 bottom.
     */
    text_block(text: string, runs: Float32Array | number[], families: string, font_size: number, min_font_size: number, line_height: number, align: number, valign: number, wrap: boolean, width: number, height: number): Float32Array;
    /**
     * Text on a path: shapes one unwrapped left-aligned line and places it
     * along `points` (a polyline, `[x0, y0, x1, y1, …]`) per `align`.
     * Returns 7 numbers per glyph: the glyph id, then its affine matrix
     * `[a, b, c, d, e, f]` (see `PlacedGlyph::matrix`). Newlines become
     * spaces; the whitespace around them is collapsed by the caller, since it
     * changes run lengths.
     */
    text_on_path(text: string, runs: Float32Array | number[], families: string, line_height: number, align: number, points: Float32Array | number[]): Float32Array;
    /**
     * A text block as glyph outlines merged per run; see `FlatText::text_outlines`.
     */
    text_outlines(text: string, runs: Float32Array | number[], families: string, font_size: number, min_font_size: number, line_height: number, align: number, valign: number, wrap: boolean, width: number, height: number, decorations: Uint8Array | number[], path: Float32Array | number[], letters: Float32Array | number[]): Float32Array;
}

export class Renderer {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Adds the scene as synced to the average, which this sample moved `x` right and `y` down.
     */
    accum_add(x: number, y: number): void;
    /**
     * Starts averaging a frame's samples (see `accum.rs`); false when it cannot at this size.
     */
    accum_begin(): boolean;
    accum_clear(): void;
    /**
     * Puts the average on the canvas, and keeps drawing it until `accum_begin` or `accum_clear`.
     */
    accum_end(): void;
    adapter_info(): string;
    /**
     * Applies the first `words` words of the delta buffer to the scene.
     */
    apply(words: number): void;
    /**
     * How many 3D pipelines are going to be needed, or were lacked by a frame, beside those told of before. Each is for
     * `begin3d`, once there is room to compile it.
     */
    ask3d(): number;
    /**
     * Whether the scene last prepared waits for some.
     */
    awaits_clusters3d(): boolean;
    /**
     * Asks the device for the 3D pipeline that is wanted soonest: one `createRenderPipeline`, and its ticket. What the device
     * answers is dropped, so the caller can have it compile that on its own time; then `take3d`. Nothing where none is left.
     */
    begin3d(): number | undefined;
    /**
     * Creates a renderer drawing into an `HTMLCanvasElement` or `OffscreenCanvas`.
     */
    static create(canvas: any, width: number, height: number): Promise<Renderer>;
    /**
     * Pointer (byte offset into WASM memory) of a word buffer holding at least
     * `min_words` words. May reallocate, so callers re-read the pointer and
     * refresh their views after calling it.
     */
    delta_buffer(min_words: number): number;
    delta_capacity(): number;
    /**
     * What the 3D scenes have been drawn with so far, for `prepare_drawn3d`: each pipeline as a count and that many words, those of
     * the first frame first. `shaders`: ids of authors' shaders, which the words name by their place in it.
     */
    drawn3d(shaders: Uint32Array | number[]): Uint32Array;
    /**
     * Asks the device for what built-in effect `index` is drawn with, for the host to take the descriptors from it and
     * compile them on its own time; then `effect_make`.
     */
    effect_ask(index: number): void;
    /**
     * Makes what `effect_ask` asked for.
     */
    effect_make(index: number): void;
    /**
     * Names of the built-in effects, in `OP_EFFECTS` index order.
     */
    effect_names(): string[];
    /**
     * Drops the shared device and its pipelines, so the next `prewarm` or
     * `create` asks for a new one. For a host that learnt of a lost device
     * before wgpu's own callback ran.
     */
    static forget_device(): void;
    free_image(id: number): void;
    /**
     * The `GPUDevice` this renderer draws with.
     */
    gpu_device(): any;
    /**
     * Forces the next render to rebuild the frame program even if no delta
     * arrived, to measure the full CPU path.
     */
    invalidate(): void;
    /**
     * How many pipelines the last frame, or `scene3d_at`, still waits for.
     */
    lacking3d(): number;
    /**
     * core's `measureText`: `[width, height]`.
     */
    measure_text(text: string, size: number, family: string, weight: number, letter_spacing: number, slant: number): Float32Array;
    /**
     * What 3D scenes are going to draw (`web/src/r3d/looks.ts`), to compile ahead of them.
     */
    prepare3d(words: Uint32Array | number[]): void;
    /**
     * Draws what the current scene is made of, its 3D scenes. False where one lacks a pipeline: it is no frame to show, and is
     * prepared again once `lacking3d` is 0.
     */
    prepare(): boolean;
    /**
     * Has pipelines that this same build (`stamp`) wrote with `drawn3d` compiled ahead of a scene; `shaders` as there.
     */
    prepare_drawn3d(words: Uint32Array | number[], shaders: Uint32Array | number[]): void;
    /**
     * Gets the GPU device every renderer on the page shares ready, ahead of the first `create`.
     */
    static prewarm(): Promise<void>;
    /**
     * The clusters of the mesh `key`; nothing where they can't be had, and it is drawn whole.
     */
    put_clusters3d(key: string, list?: Uint32Array | null): void;
    /**
     * Renders the scene offscreen and resolves to RGBA8 pixels (row-major,
     * tightly packed). The promise yields a `Uint8Array`.
     */
    read_pixels(): Promise<any>;
    /**
     * Registers font bytes under a family name; returns the font id, or
     * -1 if the bytes aren't a font.
     */
    register_font(bytes: Uint8Array | number[], family: string): number;
    /**
     * Shows the scene last prepared on the canvas.
     */
    render(): void;
    resize(width: number, height: number): void;
    /**
     * Which material of 3D scene `id` is at a point of its image, across and down from 0 to 1, or nearest to it at most
     * `reach` of its pixels off. The promise yields the op of the stream
     * that drew it, which of that op's materials it is, and which entry of it (as `scene3d_mark`), or null; undefined while it
     * can't be told for lack of a pipeline (`lacking3d`).
     */
    scene3d_at(id: number, u: number, v: number, reach: number): Promise<any>;
    /**
     * Scene `scene`'s texture `tex` (an encoder texture id) is image
     * `image`: an uploaded image or a surface.
     */
    scene3d_bind(scene: number, tex: number, image: number, kind: number): void;
    /**
     * Panorama `id` of scene `scene`: rows of linear RGBA half floats, top first.
     */
    scene3d_env(scene: number, id: number, half: Uint8Array | number[], width: number, height: number): void;
    /**
     * What 3D scenes' user shaders could not do since the last call.
     */
    scene3d_issues(): string[];
    /**
     * Marks a material over 3D scene `id` until told otherwise: `made` names what it is among, as `scene3d_at`
     * answers, flat pairs (none clears the mark), and `entry` which of its layers, from 1 at the bottom; 0 is its own.
     */
    scene3d_mark(id: number, made: Uint32Array | number[], entry: number, r: number, g: number, b: number, a: number): void;
    /**
     * Draws lines round things of 3D scene `id` until told otherwise: `made` names what each is round, one after
     * another, `counts` how many of those pairs each has, and `styles` how each looks (`Core::scene3d_outline`).
     */
    scene3d_outline(id: number, made: Uint32Array | number[], counts: Uint32Array | number[], styles: Float32Array | number[]): void;
    /**
     * Scene `scene`'s texture `tex` from straight RGBA8 rows (a data texture).
     */
    scene3d_pixels(scene: number, tex: number, rgba: Uint8Array | number[], width: number, height: number, kind: number): void;
    /**
     * What 3D scene `id` draws as this subframe: a shift in texels, a lens point, a light point and how much of a light's width the subframe stands for. `of`: 0 for none, 2 for the soft boxes alone.
     */
    scene3d_sample(id: number, of: number, jx: number, jy: number, lx: number, ly: number, gx: number, gy: number, part: number): void;
    scene3d_skipped(id: number): string[];
    /**
     * Whether what is drawn from now on is an export's: its frames wait for clusters where a preview draws a mesh whole.
     */
    set_exact3d(exact: boolean): void;
    /**
     * Whether `render` keeps what stays the same from one frame to the next (`keep.rs`). Off by default; a
     * readback never does.
     */
    set_keep(on: boolean): void;
    set_options(linear: boolean, dither: boolean): void;
    /**
     * How many of the frame's pixels across are averaged into one of what is written: 3D pictures are averaged as light for it.
     */
    set_oversample(n: number): void;
    /**
     * A 3D scene (the word stream `web/src/r3d/encode.ts` writes from
     * core's `Scene3D`) as image `id`, drawn at `width`×`height` px on
     * this renderer's device and sampled by image paints like any image.
     */
    set_scene3d(id: number, width: number, height: number, words: Uint32Array | number[]): void;
    /**
     * Image `id` is the 2D subtree under node `root` (a detached group),
     * drawn at `width`×`height` px whenever the scene changes: a
     * `Tex.surface` source for 3D maps, and an image for image paints.
     */
    set_surface(id: number, root: number, width: number, height: number): void;
    /**
     * Validates user shader `source` (`kind` 0 = fill, 1 = effect, 11 = brush) and,
     * when valid, adds it as program `id` on this device. Its draws are
     * skipped until `shader_build`; the caller compiles the pipelines
     * asynchronously first (see `web/src/user-shaders.ts`). Returns the
     * report `validate_shader` does, as JSON.
     */
    shader_add(id: number, kind: number, source: string): string;
    /**
     * `shader_add` of a source this same build (`stamp`) has checked before, with what `shader_checked` then gave.
     */
    shader_add_checked(id: number, kind: number, source: string, checked: Uint8Array | number[]): string;
    /**
     * Creates program `id`'s pipelines; from the next render it draws.
     */
    shader_build(id: number): void;
    /**
     * What checking program `id` found, which takes tens of milliseconds to find again.
     */
    shader_checked(id: number): Uint8Array;
    /**
     * The output formats of a user program's pipelines, in order (WebGPU names).
     */
    shader_formats(kind: number): string[];
    shader_remove(id: number): void;
    /**
     * What tells this build from every other: what one writes down for itself, no other can read.
     */
    static stamp(): string;
    /**
     * [build ms, encode+submit ms, apply ms, prims, ops, layers, passes,
     *  draws, culled, outlines built this frame, pool textures, pool MiB,
     *  cached outline segments, prims reused from recorded subtrees,
     *  prims left on the GPU from the previous build, 3D decode + set ms,
     *  3D draw CPU ms, 3D map refresh ms, surfaces redrawn, surfaces,
     *  band sets built this frame]
     */
    stats(): Float64Array;
    /**
     * Asks the device for `ticket`'s pipeline again, which has it compiled now, and keeps it for every renderer on it. `refused`:
     * why it can't be had. False where the ticket isn't one of this renderer's device.
     */
    take3d(ticket: number, refused?: string | null): boolean;
    /**
     * core's `layoutTextBlock` for a text node already in the scene, flat:
     * `[width, height, lineCount, then per line: start, end, top,
     * bottom, caretCount, carets…]`; empty when there is none.
     */
    text_block_layout(id: number): Float32Array;
    /**
     * Whether `ask3d` may have something to ask for.
     */
    unprepared3d(): boolean;
    /**
     * Uploads image `id` from an `ImageBitmap`, `VideoFrame`,
     * `HTMLImageElement`, `HTMLVideoElement`, `HTMLCanvasElement` or
     * `OffscreenCanvas` (a GPU copy). Call again with each new video
     * frame; the texture is reused. `mipmaps` for still images.
     */
    upload_image(id: number, source: any, mipmaps: boolean): void;
    /**
     * Resolves once the GPU has finished all submitted work.
     */
    wait_gpu(): Promise<any>;
    /**
     * A mesh whose clusters are to be made away from the page, and given with `put_clusters3d`. Each is told once.
     */
    wanted_clusters3d(): WantedClusters3D | undefined;
    /**
     * The images `prepare` lacked: let go of once 3D had its maps of them, and now read by something else. `upload_image` them
     * and prepare again.
     */
    wanted_images(): Uint32Array;
}

/**
 * A mesh for the cluster builder, copied out list by list.
 */
export class WantedClusters3D {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    colors(): Float32Array;
    indices(): Uint32Array;
    /**
     * What `put_clusters3d` knows it by, the same for the same mesh.
     */
    key(): string;
    normals(): Float32Array;
    /**
     * Whether it is one part of a mesh.
     */
    part(): boolean;
    positions(): Float32Array;
    uvs(): Float32Array;
}

/**
 * See `paths::merged_rings`.
 */
export function merge_rings(points: Float32Array | number[], counts: Uint32Array | number[]): Float32Array;

/**
 * What the clusters of a model file's mesh are made of, for keeping them in the file; `words` as the scene stream has a buffer
 * geometry. Nothing for one that is always drawn whole.
 */
export function mesh_for_clusters3d(words: Uint32Array | number[]): WantedClusters3D | undefined;

/**
 * Called with the message when the renderer panics, just before the trap.
 */
export function set_panic_listener(listener?: Function | null): void;

/**
 * `panic = "abort"` traps, and the instance is not safe to call again
 * (a `RefCell` may be left borrowed), so the host is told what happened
 * before the trap unwinds into whichever call it was. Unwinding on
 * wasm32 needs a nightly std.
 */
export function start(): void;

/**
 * Validates a user shader without a device: `kind` 0 = fill, 1 = effect, 11 = brush.
 * JSON `{ ok, diagnostics: [{ line, column, length, message }], fields:
 * [{ name, offset, scalar, components, elements, stride, type }], size, wgsl }`;
 * `line` is 1-based in `source`, 0 for a problem outside it.
 */
export function validate_shader(kind: number, source: string): string;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_mstext_free: (a: number, b: number) => void;
    readonly __wbg_renderer_free: (a: number, b: number) => void;
    readonly __wbg_wantedclusters3d_free: (a: number, b: number) => void;
    readonly merge_rings: (a: number, b: number, c: number, d: number) => [number, number];
    readonly mesh_for_clusters3d: (a: number, b: number) => number;
    readonly mstext_glyph_path: (a: number, b: number, c: number, d: number, e: number) => [number, number];
    readonly mstext_layout: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number) => [number, number];
    readonly mstext_measure_text: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => [number, number];
    readonly mstext_new: () => number;
    readonly mstext_register_font: (a: number, b: number, c: number, d: number, e: number) => number;
    readonly mstext_set_default_fallbacks: (a: number, b: number, c: number) => void;
    readonly mstext_set_family_fallbacks: (a: number, b: number, c: number, d: number, e: number) => void;
    readonly mstext_text_block: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number) => [number, number];
    readonly mstext_text_on_path: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number) => [number, number];
    readonly mstext_text_outlines: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number, p: number, q: number, r: number, s: number, t: number, u: number) => [number, number];
    readonly renderer_accum_add: (a: number, b: number, c: number) => void;
    readonly renderer_accum_begin: (a: number) => number;
    readonly renderer_accum_clear: (a: number) => void;
    readonly renderer_accum_end: (a: number) => [number, number];
    readonly renderer_adapter_info: (a: number) => [number, number];
    readonly renderer_apply: (a: number, b: number) => [number, number];
    readonly renderer_ask3d: (a: number) => number;
    readonly renderer_awaits_clusters3d: (a: number) => number;
    readonly renderer_begin3d: (a: number) => number;
    readonly renderer_create: (a: any, b: number, c: number) => any;
    readonly renderer_delta_buffer: (a: number, b: number) => number;
    readonly renderer_delta_capacity: (a: number) => number;
    readonly renderer_drawn3d: (a: number, b: number, c: number) => [number, number];
    readonly renderer_effect_ask: (a: number, b: number) => void;
    readonly renderer_effect_make: (a: number, b: number) => void;
    readonly renderer_effect_names: (a: number) => [number, number];
    readonly renderer_forget_device: () => void;
    readonly renderer_free_image: (a: number, b: number) => void;
    readonly renderer_gpu_device: (a: number) => any;
    readonly renderer_invalidate: (a: number) => void;
    readonly renderer_lacking3d: (a: number) => number;
    readonly renderer_measure_text: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => [number, number];
    readonly renderer_prepare: (a: number) => number;
    readonly renderer_prepare3d: (a: number, b: number, c: number) => [number, number];
    readonly renderer_prepare_drawn3d: (a: number, b: number, c: number, d: number, e: number) => void;
    readonly renderer_prewarm: () => any;
    readonly renderer_put_clusters3d: (a: number, b: number, c: number, d: number) => void;
    readonly renderer_read_pixels: (a: number) => any;
    readonly renderer_register_font: (a: number, b: number, c: number, d: number, e: number) => number;
    readonly renderer_render: (a: number) => [number, number];
    readonly renderer_resize: (a: number, b: number, c: number) => void;
    readonly renderer_scene3d_at: (a: number, b: number, c: number, d: number, e: number) => any;
    readonly renderer_scene3d_bind: (a: number, b: number, c: number, d: number, e: number) => void;
    readonly renderer_scene3d_env: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => void;
    readonly renderer_scene3d_issues: (a: number) => [number, number];
    readonly renderer_scene3d_mark: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => void;
    readonly renderer_scene3d_outline: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => void;
    readonly renderer_scene3d_pixels: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => void;
    readonly renderer_scene3d_sample: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number) => void;
    readonly renderer_scene3d_skipped: (a: number, b: number) => [number, number];
    readonly renderer_set_exact3d: (a: number, b: number) => void;
    readonly renderer_set_keep: (a: number, b: number) => void;
    readonly renderer_set_options: (a: number, b: number, c: number) => void;
    readonly renderer_set_oversample: (a: number, b: number) => void;
    readonly renderer_set_scene3d: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly renderer_set_surface: (a: number, b: number, c: number, d: number, e: number) => void;
    readonly renderer_shader_add: (a: number, b: number, c: number, d: number, e: number) => [number, number];
    readonly renderer_shader_add_checked: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number];
    readonly renderer_shader_build: (a: number, b: number) => [number, number];
    readonly renderer_shader_checked: (a: number, b: number) => [number, number];
    readonly renderer_shader_formats: (a: number, b: number) => [number, number];
    readonly renderer_shader_remove: (a: number, b: number) => void;
    readonly renderer_stamp: () => [number, number];
    readonly renderer_stats: (a: number) => [number, number];
    readonly renderer_take3d: (a: number, b: number, c: number, d: number) => number;
    readonly renderer_text_block_layout: (a: number, b: number) => [number, number];
    readonly renderer_unprepared3d: (a: number) => number;
    readonly renderer_upload_image: (a: number, b: number, c: any, d: number) => [number, number];
    readonly renderer_wait_gpu: (a: number) => any;
    readonly renderer_wanted_clusters3d: (a: number) => number;
    readonly renderer_wanted_images: (a: number) => [number, number];
    readonly set_panic_listener: (a: number) => void;
    readonly start: () => void;
    readonly validate_shader: (a: number, b: number, c: number) => [number, number];
    readonly wantedclusters3d_colors: (a: number) => any;
    readonly wantedclusters3d_indices: (a: number) => any;
    readonly wantedclusters3d_key: (a: number) => [number, number];
    readonly wantedclusters3d_normals: (a: number) => any;
    readonly wantedclusters3d_part: (a: number) => number;
    readonly wantedclusters3d_positions: (a: number) => any;
    readonly wantedclusters3d_uvs: (a: number) => any;
    readonly wasm_bindgen_1191a70febc59fc___convert__closures_____invoke___js_sys_2044d24e9c2bb073___Function_fn_wasm_bindgen_1191a70febc59fc___JsValue_____wasm_bindgen_1191a70febc59fc___sys__Undefined___js_sys_2044d24e9c2bb073___Function_fn_wasm_bindgen_1191a70febc59fc___JsValue_____wasm_bindgen_1191a70febc59fc___sys__Undefined_______true_: (a: number, b: number, c: any, d: any) => void;
    readonly wasm_bindgen_1191a70febc59fc___convert__closures_____invoke___wasm_bindgen_1191a70febc59fc___JsValue__core_37ee0ce0c4cd57d5___result__Result_____wasm_bindgen_1191a70febc59fc___JsError___true_: (a: number, b: number, c: any) => [number, number];
    readonly wasm_bindgen_1191a70febc59fc___convert__closures_____invoke___wasm_bindgen_1191a70febc59fc___sys__JsNullable_wgpu_1da0beaa27c83114___backend__webgpu__webgpu_sys__gen_GpuError__GpuError___core_37ee0ce0c4cd57d5___result__Result_____wasm_bindgen_1191a70febc59fc___JsError___true_: (a: number, b: number, c: any) => [number, number];
    readonly wasm_bindgen_1191a70febc59fc___convert__closures_____invoke___wasm_bindgen_1191a70febc59fc___sys__JsNullable_wgpu_1da0beaa27c83114___backend__webgpu__webgpu_sys__gen_GpuError__GpuError___core_37ee0ce0c4cd57d5___result__Result_____wasm_bindgen_1191a70febc59fc___JsError___true__87: (a: number, b: number, c: any) => [number, number];
    readonly wasm_bindgen_1191a70febc59fc___convert__closures_____invoke___wasm_bindgen_1191a70febc59fc___sys__JsNullable_wgpu_1da0beaa27c83114___backend__webgpu__webgpu_sys__gen_GpuError__GpuError___core_37ee0ce0c4cd57d5___result__Result_____wasm_bindgen_1191a70febc59fc___JsError___true__88: (a: number, b: number, c: any) => [number, number];
    readonly wasm_bindgen_1191a70febc59fc___convert__closures_____invoke___wgpu_1da0beaa27c83114___backend__webgpu__webgpu_sys__gen_GpuDeviceLostInfo__GpuDeviceLostInfo______true_: (a: number, b: number, c: any) => void;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __wbindgen_exn_store: (a: number) => void;
    readonly __externref_table_alloc: () => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_destroy_closure: (a: number, b: number) => void;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __externref_drop_slice: (a: number, b: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
