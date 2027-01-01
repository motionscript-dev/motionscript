import { native, type BuiltSolid, type MeshClusters, type NativeRendererHandle, type NativeText, type PassTime, type Pixels, type VideoEncoderChoice, type VideoExportAudio, type VideoExportOptions } from "./native.js";

export type { BuiltSolid, MeshClusters, PassTime, Pixels, VideoEncoderChoice, VideoExportAudio, VideoExportOptions } from "./native.js";

const INITIAL_DELTA_WORDS = 1 << 16;

function isPixels(source: unknown): source is Pixels {
    const s = source as Partial<Pixels> | null;
    return !!s && typeof s.width === "number" && typeof s.height === "number" && s.data instanceof Uint8Array;
}

/**
 * The WASM `Renderer`'s surface (`@motionscript/renderer`'s `ms_renderer.d.ts`)
 * over the native addon, so the page's `WgpuBackend` can `attach` to it with
 * {@link NativeRenderer.memory} as its delta memory. Images arrive as
 * {@link Pixels}, not browser image sources, and `read_pixels`/`wait_gpu`
 * block the thread before they resolve.
 */
export class NativeRenderer {
    /** Stands in for WASM memory: `delta_buffer` replaces `buffer` when it grows, which is how `DeltaWriter` knows to refresh its views. */
    readonly memory = { buffer: new ArrayBuffer(INITIAL_DELTA_WORDS * 4) };

    private constructor(private readonly r: NativeRendererHandle) {}

    /** A renderer `width`×`height` px on the process's shared GPU device. */
    static create(width: number, height: number): NativeRenderer {
        return new NativeRenderer(native.NativeRenderer.create(width, height));
    }

    /** Drops the shared GPU device. Call once every renderer is freed, before the process exits. */
    static releaseDevice(): void {
        native.NativeRenderer.releaseDevice();
    }

    delta_buffer(minWords: number): number {
        if (this.memory.buffer.byteLength < minWords * 4) {
            let words = INITIAL_DELTA_WORDS;
            while (words < minWords) words *= 2;
            this.memory.buffer = new ArrayBuffer(words * 4);
        }
        return 0;
    }

    delta_capacity(): number {
        return this.memory.buffer.byteLength / 4;
    }

    apply(words: number): void {
        this.r.apply(new Uint32Array(this.memory.buffer, 0, Math.min(words, this.delta_capacity())));
    }

    effect_names(): string[] {
        return native.NativeRenderer.effectNames();
    }

    adapter_info(): string {
        return this.r.adapterInfo();
    }

    /** Clusters that came with a model file, by the key of their mesh; without a list, that they are gone with it. */
    keep_clusters3d(key: string, list?: Uint32Array): void {
        this.r.keepClusters3D(key, list);
    }

    gpu_device(): null {
        return null;
    }

    set_options(linear: boolean, dither: boolean): void {
        this.r.setOptions(linear, dither);
    }

    set_oversample(n: number): void {
        this.r.setOversample(n);
    }

    resize(width: number, height: number): void {
        this.r.resize(width, height);
    }

    register_font(bytes: Uint8Array, family: string): number {
        return this.r.registerFont(bytes, family);
    }

    upload_image(id: number, source: unknown, mipmaps: boolean): void {
        if (!isPixels(source)) throw new Error("upload_image: a Node renderer takes { width, height, data } pixels");
        this.r.uploadRgba(id, source.width, source.height, source.data, mipmaps);
    }

    set_scene3d(id: number, width: number, height: number, words: Uint32Array | number[]): void {
        this.r.setScene3D(id, width, height, words instanceof Uint32Array ? words : Uint32Array.from(words));
    }

    prepare3d(words: Uint32Array): void {
        this.r.prepare3D(words);
    }

    /** Nothing waits for a pipeline here: what is known to be drawn is compiled when asked for, the rest as it is drawn. */
    unprepared3d(): boolean {
        return true;
    }

    ask3d(): number {
        this.r.compile3D();
        return 0;
    }

    lacking3d(): number {
        return 0;
    }

    set_surface(id: number, root: number, width: number, height: number): void {
        this.r.setSurface(id, root, width, height);
    }

    scene3d_bind(scene: number, tex: number, image: number, kind: number): void {
        this.r.scene3DBind(scene, tex, image, kind);
    }

    scene3d_pixels(scene: number, tex: number, rgba: Uint8Array, width: number, height: number, kind: number): void {
        this.r.scene3DPixels(scene, tex, rgba, width, height, kind);
    }

    scene3d_env(scene: number, id: number, half: Uint8Array, width: number, height: number): void {
        this.r.scene3DEnv(scene, id, half, width, height);
    }

    scene3d_skipped(id: number): string[] {
        return this.r.scene3DSkipped(id);
    }

    free_image(id: number): void {
        this.r.freeImage(id);
    }

    measure_text(text: string, size: number, family: string, weight: number, letterSpacing: number, slant: number): Float32Array {
        return Float32Array.from(this.r.measureText(text, size, family, weight, letterSpacing, slant));
    }

    text_block_layout(id: number): Float32Array {
        return Float32Array.from(this.r.textBlockLayout(id));
    }

    shader_add(id: number, kind: number, source: string): string {
        return this.r.shaderAdd(id, kind, source);
    }

    shader_build(id: number): void {
        this.r.shaderBuild(id);
    }

    shader_remove(id: number): void {
        this.r.shaderRemove(id);
    }

    scene3d_issues(): string[] {
        return this.r.scene3DIssues();
    }

    /** Where the GPU time of 3D scene `id`'s last draw went, pass by pass: a measuring hook, empty unless the process runs with `MS_GPU_TIMERS=1`. */
    scene3d_times(id: number): PassTime[] {
        return this.r.scene3DTimes(id);
    }

    shader_formats(kind: number): string[] {
        return this.r.shaderFormats(kind);
    }

    /** Native frames are drawn, whole, when read; a canvas `render` has nothing to present to. */
    prepare(): boolean {
        return true;
    }

    render(): void {}

    invalidate(): void {
        this.r.invalidate();
    }

    accum_begin(): boolean {
        return this.r.accumBegin();
    }

    accum_add(x: number, y: number): void {
        this.r.accumAdd(x, y);
    }

    accum_end(): void {
        this.r.accumEnd();
    }

    accum_clear(): void {
        this.r.accumClear();
    }

    scene3d_sample(id: number, of: number, jx: number, jy: number, lx: number, ly: number, gx: number, gy: number, part: number): void {
        this.r.scene3DSample(id, of, jx, jy, lx, ly, gx, gy, part);
    }

    scene3d_mark(id: number, made: Uint32Array, entry: number, r: number, g: number, b: number, a: number): void {
        this.r.scene3DMark(id, made, entry, r, g, b, a);
    }

    scene3d_outline(id: number, made: Uint32Array, counts: Uint32Array, styles: Float32Array): void {
        this.r.scene3DOutline(id, made, counts, styles);
    }

    scene3d_at(id: number, u: number, v: number, reach: number): Promise<Uint32Array | null> {
        return new Promise((resolve) => resolve(this.r.scene3DAt(id, u, v, reach) ?? null));
    }

    wait_gpu(): Promise<void> {
        return new Promise((resolve) => {
            this.r.waitGpu();
            resolve();
        });
    }

    read_pixels(): Promise<Uint8Array> {
        return new Promise((resolve) => resolve(this.r.readPixels()));
    }

    /**
     * Starts a video export of this renderer's frames: each `exportFrame` draws the current scene, averages it down to
     * the output size and converts it on the GPU, and queues it for ffmpeg on a thread of its own. The renderer's size
     * must be a whole multiple of the output's. Returns the encoder chosen; an error starting `[no-encoder]` means this
     * ffmpeg has none for the codec that runs here.
     */
    exportBegin(options: VideoExportOptions): string {
        return this.r.exportBegin(options);
    }

    /** Draws the current scene into the export; waits only while every frame slot is still on its way to ffmpeg. */
    exportFrame(): void {
        this.r.exportFrame();
    }

    /** Waits for the encoder and writes the file, muxing `audio` when given. */
    exportFinish(audio?: VideoExportAudio): void {
        this.r.exportFinish(audio ?? null);
    }

    /** Stops an export in progress and removes what it wrote. */
    exportAbort(): void {
        this.r.exportAbort();
    }

    /** The encoder an export of `codec` would use with this ffmpeg on this GPU, probed once per process. */
    videoEncoder(ffmpeg: string, codec: VideoExportOptions["codec"], preferSoftware = false): VideoEncoderChoice {
        const choice = this.r.videoEncoder(ffmpeg, codec, preferSoftware);
        return { ...choice, encoder: choice.encoder ?? null };
    }

    stats(): Float64Array {
        return Float64Array.from(this.r.stats());
    }

    /** Releases its GPU resources now; later calls throw. */
    free(): void {
        this.r.free();
    }
}

/**
 * The page's `MsText` (`ms-text`'s wasm API): the same arguments, and the
 * same flat results as `Float32Array`s.
 */
export class MsText {
    private readonly t: NativeText = new native.MsText();

    register_font(bytes: Uint8Array, family: string): number {
        return this.t.registerFont(bytes, family);
    }

    set_family_fallbacks(family: string, ids: Uint32Array): void {
        this.t.setFamilyFallbacks(family, ids);
    }

    set_default_fallbacks(ids: Uint32Array): void {
        this.t.setDefaultFallbacks(ids);
    }

    measure_text(text: string, size: number, family: string, weight: number, letterSpacing: number, slant: number): Float32Array {
        return Float32Array.from(this.t.measureText(text, size, family, weight, letterSpacing, slant));
    }

    layout(text: string, runs: Float32Array, families: string, lineHeight: number, align: number, maxWidth: number, boxWidth: number): Float32Array {
        return Float32Array.from(this.t.layout(text, runs, families, lineHeight, align, maxWidth, boxWidth));
    }

    text_block(text: string, runs: Float32Array, families: string, fontSize: number, minFontSize: number, lineHeight: number, align: number, valign: number, wrap: boolean, width: number, height: number): Float32Array {
        return Float32Array.from(this.t.textBlock(text, runs, families, fontSize, minFontSize, lineHeight, align, valign, wrap, width, height));
    }

    glyph_path(font: number, glyph: number, size: number, weight: number): Float32Array {
        return Float32Array.from(this.t.glyphPath(font, glyph, size, weight));
    }

    text_outlines(
        text: string, runs: Float32Array, families: string, fontSize: number, minFontSize: number, lineHeight: number, align: number, valign: number,
        wrap: boolean, width: number, height: number, decorations: Uint8Array, path: Float32Array, letters: Float32Array,
    ): Float32Array {
        return Float32Array.from(this.t.textOutlines(text, runs, families, fontSize, minFontSize, lineHeight, align, valign, wrap, width, height, decorations, path, letters));
    }

    merge_rings(points: Float32Array, counts: Uint32Array): number[] {
        return native.mergeRings(points, counts);
    }

    text_on_path(text: string, runs: Float32Array, families: string, lineHeight: number, align: number, points: Float32Array): Float32Array {
        return Float32Array.from(this.t.textOnPath(text, runs, families, lineHeight, align, points));
    }

    free(): void {}
}

/** What the solid modeler makes of a recipe (crates/model), as `@motionscript/renderer`'s host takes it. */
export function buildSolid(recipe: string): BuiltSolid {
    return native.buildSolid(recipe);
}

/**
 * How a mesh's UVs lie on it, four numbers a vertex: metres in a unit of u and of v, and how far each goes around once
 * where it closes (0 where it doesn't). `unit`: how long a unit along each of its axes is.
 */
export function measureUvs(positions: Float32Array, normals: Float32Array, uvs: Float32Array, indices: Uint32Array, unit: readonly [number, number, number] = [1, 1, 1]): Float32Array {
    return native.measureUvs(positions, normals, uvs, indices, [...unit]);
}

/** The clusters of a large mesh, for `prepareModel3D` (`@motionscript/renderer`) to keep in its file: `words` are a geometry of the scene stream. Null for one whose key is among `had`. */
export function meshClusters3D(words: Uint32Array, had?: string[]): MeshClusters | null {
    return native.meshClusters3D(words, had);
}

/** The WASM `validate_shader`: user WGSL (`kind` 0 = fill, 1 = effect, 11 = brush) checked without a device, as JSON. */
export function validate_shader(kind: number, source: string): string {
    return native.validateShader(kind, source);
}

/** A PNG, JPEG, WebP or GIF (its first frame) as premultiplied pixels, EXIF orientation applied. */
export function decodeImage(bytes: Uint8Array): Pixels {
    return native.decodeImage(bytes);
}

/** An SVG as premultiplied pixels at `width`×`height` (stretched), or at its own size. Text in it is not drawn. */
export function rasterizeSvg(bytes: Uint8Array, width?: number, height?: number): Pixels {
    return native.rasterizeSvg(bytes, width, height);
}

/** Premultiplied pixels resized (Lanczos3): what an image over the texture limit is drawn from. */
export function resizeImage(image: Pixels, width: number, height: number): Pixels {
    return native.resizeImage(image.data, image.width, image.height, width, height);
}

/** Premultiplied RGBA8 rows (a readback) as straight alpha, in place: what PNG and JPEG encoders take. */
export function unpremultiply(rgba: Uint8Array): Uint8Array {
    for (let i = 0; i < rgba.length; i += 4) {
        const a = rgba[i + 3];
        if (a === 255 || a === 0) continue;
        for (let c = i; c < i + 3; c++) rgba[c] = Math.min(255, Math.round((rgba[c] * 255) / a));
    }
    return rgba;
}

/** Straight-alpha RGBA8 rows as a PNG file. */
export function encodePng(rgba: Uint8Array, width: number, height: number): Uint8Array {
    return native.encodePng(rgba, width, height);
}

/** RGBA8 rows as a JPEG file (alpha dropped), `quality` 1–100. */
export function encodeJpeg(rgba: Uint8Array, width: number, height: number, quality = 92): Uint8Array {
    return native.encodeJpeg(rgba, width, height, quality);
}
