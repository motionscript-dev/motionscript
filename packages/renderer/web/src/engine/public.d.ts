// The package's published types (dist/index.d.ts): the engine entry's surface.
import type { BufferGeometry3D, EngineRenderContext, MeasureContext2D, ModelInfo3D, PlatformDeps, Scene3D, Solid, StorageAdapter } from "@motionscript/core";

export interface WgpuRendererOptions {
    /** Where `ms_renderer_bg.wasm` is served; defaults to beside this module. */
    wasmUrl?: string | URL;
    /** Where `ms_model.wasm` is served, which is loaded for the first solid that is more than a plain shape; defaults to beside this module. */
    modelerUrl?: string | URL;
    /** Fetches an asset's bytes (images, video, audio, fonts); defaults to `fetch`, rejecting on a failed response. */
    loadBytes?: (src: string) => Promise<Blob>;
    /** The bytes the host already holds for a source, or `null`; a video it holds none of is streamed from its URL. */
    localBytes?: (src: string) => Promise<Blob | null>;
    /** How a video clip is opened for frame reads: `@motionscript/browser` passes mediabunny over WebCodecs. */
    videos: VideoOpener;
}

/** The renderer's asset storage: decoded images and video frames, and font bytes. */
export interface WgpuStorageAdapter extends StorageAdapter {}

/** A solid as buffers, its named parts apart; `null` where it could not be built. Its modeler must be loaded, as it is once a frame that draws it is ready. */
export declare function solidMesh(solid: Solid, storage: WgpuStorageAdapter): BufferGeometry3D | null;

/** A model file's size at rest and its parts' materials, for `sceneParts3D`; `null` until it has loaded. */
export declare function modelInfo3D(src: string, storage: WgpuStorageAdapter): ModelInfo3D | null;

/** The clusters of a geometry of the scene stream, and what they are known by (`mesh_for_clusters3d`, `@motionscript/renderer-native`'s `meshClusters3D`); `null` for one that is always drawn whole. */
export type MeshClusters = (words: Uint32Array, had: string[]) => { key: string; list: Uint32Array } | null | Promise<{ key: string; list: Uint32Array } | null>;

/** A model file with what its large meshes are drawn by saved in it, for a platform's `prepareModel3D`; the same bytes where there is nothing to save. */
export declare function withClusters(file: Uint8Array, clustersOf: MeshClusters): Promise<Uint8Array>;

export interface GlbFile {
    bytes: Uint8Array;
    /** What of the scene is not in it, in words. */
    left: string[];
}

/** The scene's meshes as a GLB file, each named part with a material of its own. `omit` leaves out places in `scene.ops()`. The pictures on its materials need `pictures`, and images decoded to pixels, as a server's are. Colour names need the scene's theme in scope (`withTheme`). */
export declare function sceneGlb(scene: Scene3D, storage: WgpuStorageAdapter, options?: SceneGlbOptions): GlbFile;

export interface SceneGlbOptions {
    omit?: ReadonlySet<number>;
    pictures?: {
        /** Straight-alpha RGBA8 rows, top first, as a PNG file. */
        png(pixels: { width: number; height: number; data: Uint8Array }): Uint8Array;
        /** How a mesh's UVs lie on it: `measureUvs` of `@motionscript/renderer-native`. */
        measure(positions: Float32Array, normals: Float32Array, uvs: Float32Array, indices: Uint32Array): Float32Array;
    };
}

/** A session's WebGPU surface. */
export type WgpuSurfaceContext = EngineRenderContext & {
    /** Settles once the surface `mount` began can draw (its device is up). */
    whenMounted(): Promise<void>;
    /** The frame last drawn, copied into a fresh 2D canvas, or `undefined` before one was. */
    snapshotCanvas(): HTMLCanvasElement | undefined;
};

export interface RenderContextOptions {
    /**
     * For a surface someone watches: what stays the same from one frame to the next is kept as a picture on the GPU, so a
     * drawing of hundreds of strokes costs only what changes over it. The pixels are the same; an export or a still, which
     * draws a frame once, has nothing to gain. Off by default.
     */
    live?: boolean;
}

/** What a platform draws a session's frames with, and the storage and measurement they read from. */
export interface WgpuRenderer {
    createStorageAdapter(deps: PlatformDeps): WgpuStorageAdapter;
    createRenderContext(storage: WgpuStorageAdapter, options?: RenderContextOptions): WgpuSurfaceContext;
    createMeasureContext(storage: WgpuStorageAdapter): MeasureContext2D;
    /** `withClusters` in workers of the page. */
    prepareModel?(file: Uint8Array): Promise<Uint8Array>;
    dispose?(): void;
}

/** Whether this browser can run the renderer (WebGPU with an adapter). Asked once per page. */
export declare function isWgpuSupported(): Promise<boolean>;

/** A GPU fault on the page. Every surface shares one device, so each is news for all of them. */
export type WgpuEvent =
    | { type: "device-lost"; reason: string; message: string }
    | { type: "device-restored" }
    | { type: "gpu-error"; error: "validation" | "out-of-memory" | "internal"; message: string }
    | { type: "crashed"; message: string };

/**
 * Calls `listener` on every GPU fault on the page; returns the unsubscribe.
 * A lost device is replaced and every live surface remounted on the new one
 * (`device-restored` once it is up); each fault also reaches every surface's
 * render issues, and fails an export under way with a `RenderBackendError`.
 */
export declare function onWgpuEvent(listener: (event: WgpuEvent) => void): () => void;

/**
 * Loads the renderer's WASM, for @motionscript/browser's createBrowserEngine()
 * to draw with. Rejects where WebGPU is unavailable only once a surface mounts;
 * check {@link isWgpuSupported} first.
 */
export declare function createWgpuRenderer(options: WgpuRendererOptions): Promise<WgpuRenderer>;

// ── User shaders (WGSL) ─────────────────────────────────────────────────────

/** 2D's scopes, and 3D's: a surface, a lighting, a light, a layer's mask, a sky, volumetric fog, a post pass, a tone curve. */
export type ShaderScope = "fill" | "effect" | "brush" | "surface" | "lighting" | "light" | "mask" | "sky" | "air" | "post" | "tone";

/** One problem in an author's source. `line`/`column` are 1-based; 0 = not in the source. */
export interface ShaderDiagnostic {
    line: number;
    column: number;
    length: number;
    message: string;
    /** `naga`: the renderer's validation; `browser`: the GPU's own compile (`getCompilationInfo`). */
    source: "naga" | "browser";
}

/** One member of the source's `struct Params`, as WGSL's uniform layout places it. */
export interface ShaderField {
    name: string;
    /** Byte offset in `Params`. */
    offset: number;
    /** 0 f32, 1 i32, 2 u32. */
    scalar: number;
    /** Components per element (1–4). */
    components: number;
    /** Elements (array length or matrix columns), `stride` bytes apart. */
    elements: number;
    stride: number;
    /** The WGSL type (`vec3<f32>`, `array<vec4<f32>, 4>`). */
    type: string;
}

export interface ShaderReport {
    ok: boolean;
    diagnostics: ShaderDiagnostic[];
    fields: ShaderField[];
    /** Size of `Params` in bytes. */
    size: number;
    /** The assembled module. */
    wgsl?: string;
}

/**
 * Validates a WGSL shader with naga (loading the renderer's WASM on
 * first use): diagnostics located in `source`, and the reflected `Params`.
 */
export declare function validateShader(scope: ShaderScope, source: string, wasmUrl?: string | URL, textures?: readonly { name: string }[]): Promise<ShaderReport>;

/** What the renderer puts in front of an author's code, for an editor to show. */
export declare const WGSL_PRELUDE: Record<ShaderScope, string>;

export interface ShaderPreviewInput {
    /** 3D's draw over a small scene: a surface on a ball, a sky behind a mirror ball, fog and a post pass over a still life. */
    scope: ShaderScope;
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
    /** Before/after: left of `split × width` shows the content without the shader (a fill, an effect, fog, a post pass). */
    split?: number | null;
    /** A fill's, a brush's or a 3D shader's texture (`sample_texture`). */
    texture?: ImageBitmap | null;
    /** Brushes: the stroke's colour (default near black), and the brush's seed (default 1). */
    color?: readonly [number, number, number, number];
    seed?: number;
}

export interface ShaderStatus {
    state: "compiling" | "ready" | "failed" | "empty";
    /** naga's, then the browser's. */
    diagnostics: ShaderDiagnostic[];
}

/**
 * One preview surface on its own WebGPU device. `draw` never waits: a program
 * still compiling draws what lies beneath, and the last input is drawn again
 * when it is ready (`onDraw` says so).
 */
export declare class ShaderPreview {
    /** Called after a redraw the preview made by itself (a program became ready). */
    onDraw: (() => void) | null;
    static create(canvas: HTMLCanvasElement | OffscreenCanvas, wasmUrl?: string | URL): Promise<ShaderPreview>;
    /** Draws `input` at the canvas's current size. */
    draw(input: ShaderPreviewInput): ShaderStatus;
    /** Draws `input` once its program has compiled, and resolves to the frame (straight alpha). */
    pixels(input: ShaderPreviewInput): Promise<ImageData>;
    /** The same, encoded. */
    snapshot(input: ShaderPreviewInput, type?: string, quality?: number): Promise<Blob>;
    /** Settles once every program drawn so far is ready or failed. */
    whenReady(): Promise<void>;
    /** A program's state and diagnostics (compiling it if it is new). */
    status(scope: ShaderScope, source: string): ShaderStatus;
    destroy(): void;
}

/** Experimental: the bytes of an export stream for a native host process, as recorded so far. */
export interface NativeExportStream {
    /** Bytes waiting to be taken. */
    readonly size: number;
    record(op: number, words: ArrayLike<number>, tail?: Uint8Array): void;
    /** Everything recorded since the last call. */
    take(): Uint8Array;
}

/** Experimental: a render context whose frames go to a native host process (`crates/renderer/src/replay.rs`). */
export type NativeExportContext = EngineRenderContext & {
    readonly out: NativeExportStream;
    /** The scene as last drawn is the next video frame. */
    frameDone(): void;
    /** Images handed to the host, and the ms spent reading their pixels. */
    readonly recorder: { imageUploads: number; imageMs: number };
};

/** The export stream's record kinds (`crates/renderer/src/replay.rs`). */
export declare const NATIVE_RECORD: {
    readonly BEGIN: 1; readonly APPLY: 2; readonly FONT: 3; readonly IMAGE: 4; readonly SURFACE: 5; readonly SCENE3D: 6;
    readonly SCENE3D_BIND: 7; readonly SCENE3D_PIXELS: 8; readonly FREE_IMAGE: 9; readonly SHADER_ADD: 10; readonly SHADER_BUILD: 11;
    readonly SHADER_REMOVE: 12; readonly OPTIONS: 13; readonly RESIZE: 14; readonly FRAME: 15; readonly AUDIO: 16; readonly END: 17;
    readonly INVALIDATE: 18; readonly CREATE: 19; readonly SCENE3D_ENV: 20;
};
export declare const NATIVE_STREAM_VERSION: number;

/** Experimental: see {@link NativeExportContext}. */
export declare function createNativeExportContext(
    storage: WgpuStorageAdapter,
    options: { viewport: { width: number; height: number }; effects: readonly string[]; size: { width: number; height: number } },
): NativeExportContext;

/** Decoded pixels: premultiplied, sRGB-encoded RGBA8 rows. */
export interface RgbaImage {
    width: number;
    height: number;
    data: Uint8Array;
}

/** What a host decoder returns: a browser's `ImageBitmap`, or pixels. */
export type DecodedSource = ImageBitmap | RgbaImage;

/** An SVG, kept so it can be drawn again at the size a draw needs. */
export interface VectorImage {
    readonly image: DecodedSource;
    rasterize(width: number, height: number): Promise<DecodedSource>;
}

/** How a storage adapter decodes images. */
export interface ImageDecoder {
    /** A raster image's bytes, no larger than `maxEdge` px along its long side. */
    raster(blob: Blob, maxEdge: number): Promise<DecodedSource>;
    vector(svg: Blob): Promise<VectorImage>;
    close(image: DecodedSource): void;
}

/** One frame off a video stream. */
export interface ReaderSample {
    /** Seconds. */
    readonly timestamp: number;
    image(): Promise<DecodedSource>;
    /** Releases the sample (not the image `image` returned). */
    close(): void;
}

/** A forward stream of a video's samples from a time, and the key frame at or before a time. */
export interface FrameSource {
    samples(start: number): AsyncGenerator<ReaderSample, void, unknown>;
    keyFrameAt(time: number): Promise<number | null>;
}

/** How an opener reaches a video's bytes. */
export interface VideoAccess {
    /** The address the source's bytes live at now. */
    address(): string;
    bytes(url: string): Promise<Blob>;
    local?(url: string): Promise<Blob | null>;
}

export interface OpenedVideo {
    /** Seconds. */
    duration: number;
    /** Display size, px. */
    width: number;
    height: number;
    frames: FrameSource;
    dispose(): void;
}

/** How a storage adapter opens video clips for frame reads. */
export interface VideoOpener {
    open(src: string, access: VideoAccess): Promise<OpenedVideo>;
}

/** The ms-text calls core's text measurement uses (`MsText`'s, flat results). */
export interface Shaper {
    register_font(bytes: Uint8Array, family: string): number;
    measure_text(text: string, size: number, family: string, weight: number, letterSpacing: number, slant: number): Float32Array;
    text_block(text: string, runs: Float32Array, families: string, fontSize: number, minFontSize: number, lineHeight: number, align: number, valign: number, wrap: boolean, width: number, height: number): Float32Array;
    /** Letters as paths; without it a solid has no letters. */
    text_outlines?(
        text: string, runs: Float32Array, families: string, fontSize: number, minFontSize: number, lineHeight: number, align: number, valign: number,
        wrap: boolean, width: number, height: number, decorations: Uint8Array, path: Float32Array, letters: Float32Array,
    ): Float32Array;
    /** Closed lines as what they fill together: per line its count, then its points. */
    merge_rings?(points: Float32Array, counts: Uint32Array): ArrayLike<number>;
}

/** What the solid modeler makes of a recipe: no buffers where `told` has issues. */
export interface BuiltSolid {
    positions: Float32Array;
    normals: Float32Array;
    uvs: Float32Array;
    indices: Uint32Array;
    /** Start, count and part of each run of indices. */
    groups: Uint32Array;
    /** JSON: `{ parts, notes, issues, hash }`. */
    told: string;
}

/** Where a {@link HostRenderContext} draws: an object with the WASM `Renderer`'s methods, and the memory `delta_buffer` points into. */
export interface HostSurface {
    renderer: object;
    memory: { buffer: ArrayBufferLike };
}

/** A render context with no canvas, drawing through a {@link HostSurface}; frames are read back. */
export type HostRenderContext = EngineRenderContext & {
    whenMounted(): Promise<void>;
    /** The next frame draws `width`×`height` px. */
    setSize(size: { width: number; height: number }): void;
    /** The frame last drawn, as RGBA8 rows with premultiplied alpha. */
    readPixels(): Promise<Uint8Array>;
    /** What this context draws on (the `HostRendererOptions.createSurface` result), for a host that drives it beyond a readback. */
    readonly hostSurface: HostSurface;
};

export interface HostRendererOptions {
    /** A renderer `width`×`height` px with the WASM `Renderer`'s surface, and its delta memory (`@motionscript/renderer-native`'s `NativeRenderer`). */
    createSurface(width: number, height: number): HostSurface;
    /** Text shaping for core's measurement (`@motionscript/renderer-native`'s `MsText`). */
    createShaper(): Shaper;
    /** The solid modeler (`@motionscript/renderer-native`'s `buildSolid`). */
    buildSolid(recipe: string): BuiltSolid;
    /** Image decoders returning premultiplied pixels. */
    images: ImageDecoder;
    /** Opens video clips for frame reads, yielding pixels. */
    videos: VideoOpener;
    /** Fetches an asset's bytes. */
    loadBytes(src: string): Promise<Blob>;
}

/** A {@link WgpuRenderer} for a host with no browser; frames are read back from its contexts. */
export interface HostRenderer {
    createStorageAdapter(deps: PlatformDeps): WgpuStorageAdapter;
    /** `size` is the render target in pixels; set it per frame with `setSize`. Defaults to the viewport. */
    createRenderContext(storage: WgpuStorageAdapter, size?: { width: number; height: number }): HostRenderContext;
    createMeasureContext(storage: WgpuStorageAdapter): MeasureContext2D;
    dispose?(): void;
}

/** The renderer for a host that draws natively (Node): the page's storage, adapter and backend over a renderer, shaper and decoders the host supplies. Loads no WASM. */
export declare function createHostRenderer(options: HostRendererOptions): HostRenderer;
