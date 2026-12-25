import { createRequire } from "node:module";

/** Premultiplied, sRGB-encoded RGBA8 rows: what `uploadRgba` takes and the decoders return. */
export interface Pixels {
    width: number;
    height: number;
    data: Uint8Array;
}

/** One GPU pass of a 3D scene, in milliseconds from the scene's first. A tile-based GPU overlaps passes, so they do not add up. */
export interface PassTime {
    pass: string;
    startMs: number;
    endMs: number;
}

export interface NativeRendererHandle {
    adapterInfo(): string;
    apply(words: Uint32Array): void;
    resize(width: number, height: number): void;
    registerFont(bytes: Uint8Array, family: string): number;
    uploadRgba(id: number, width: number, height: number, rgba: Uint8Array, mipmaps: boolean): void;
    setScene3D(id: number, width: number, height: number, words: Uint32Array): void;
    prepare3D(words: Uint32Array): void;
    missing3D(): number;
    make3D(keep: boolean): void;
    setSurface(id: number, root: number, width: number, height: number): void;
    scene3DBind(scene: number, tex: number, image: number, kind: number): void;
    scene3DPixels(scene: number, tex: number, rgba: Uint8Array, width: number, height: number, kind: number): void;
    scene3DEnv(scene: number, id: number, half: Uint8Array, width: number, height: number): void;
    scene3DSkipped(id: number): string[];
    freeImage(id: number): void;
    measureText(text: string, size: number, family: string, weight: number, letterSpacing: number, slant: number): number[];
    textBlockLayout(id: number): number[];
    setOptions(linear: boolean, dither: boolean): void;
    shaderAdd(id: number, kind: number, source: string): string;
    shaderBuild(id: number): void;
    shaderRemove(id: number): void;
    scene3DIssues(): string[];
    scene3DTimes(id: number): PassTime[];
    shaderFormats(kind: number): string[];
    invalidate(): void;
    accumBegin(): boolean;
    accumAdd(): void;
    accumEnd(): void;
    accumClear(): void;
    scene3DSample(id: number, active: boolean, jx: number, jy: number, lx: number, ly: number, gx: number, gy: number, part: number): void;
    readPixels(): Uint8Array;
    exportBegin(options: VideoExportOptions): string;
    exportFrame(): void;
    exportFinish(audio?: VideoExportAudio | null): void;
    exportAbort(): void;
    videoEncoder(ffmpeg: string, codec: string, preferSoftware?: boolean): VideoEncoderChoice;
    waitGpu(): void;
    stats(): number[];
    free(): void;
}

/** What a video export encodes (see the addon's `export/mod.rs`): the output size and rate, the codec, container and bitrate, the ffmpeg to run and the finished file. */
export interface VideoExportOptions {
    width: number;
    height: number;
    fps: number;
    codec: "avc" | "hevc" | "av1" | "vp9";
    container: "mp4" | "webm";
    bitrate: number;
    /** Seconds between key frames. */
    keyFrameInterval: number;
    ffmpeg: string;
    /** An ffmpeg encoder by name; else the best that opens on this GPU, hardware first unless `preferSoftware`. */
    encoder?: string;
    preferSoftware?: boolean;
    /** NVENC encoders taking GOPs in turn: two by default on the GPU-memory route, one through ffmpeg. */
    lanes?: number;
    /** Allow NVENC to encode frames where they lie in GPU memory (NVIDIA under Vulkan, Windows and Linux); default true. */
    direct?: boolean;
    out: string;
}

/** The mixed soundtrack an export muxes: interleaved little-endian f32 PCM. */
export interface VideoExportAudio {
    sampleRate: number;
    channels: number;
    pcm: Uint8Array;
    bitrate: number;
}

export interface VideoEncoderChoice {
    /** The encoder an export would use, or null when none opens. */
    encoder: string | null;
    hardware: boolean;
    candidates: { name: string; works: boolean }[];
}

export interface NativeText {
    registerFont(bytes: Uint8Array, family: string): number;
    setFamilyFallbacks(family: string, ids: Uint32Array): void;
    setDefaultFallbacks(ids: Uint32Array): void;
    measureText(text: string, size: number, family: string, weight: number, letterSpacing: number, slant: number): number[];
    layout(text: string, runs: Float32Array, families: string, lineHeight: number, align: number, maxWidth: number, boxWidth: number): number[];
    textBlock(text: string, runs: Float32Array, families: string, fontSize: number, minFontSize: number, lineHeight: number, align: number, valign: number, wrap: boolean, width: number, height: number): number[];
    glyphPath(font: number, glyph: number, size: number, weight: number): number[];
    textOutlines(
        text: string, runs: Float32Array, families: string, fontSize: number, minFontSize: number, lineHeight: number, align: number, valign: number,
        wrap: boolean, width: number, height: number, decorations: Uint8Array, path: Float32Array, letters: Float32Array,
    ): number[];
    textOnPath(text: string, runs: Float32Array, families: string, lineHeight: number, align: number, points: Float32Array): number[];
}

/** Where a mesh bends: its own vertices as they are, and those it was cut at to say it, which come after them. */
export interface WornMesh {
    /** Where each new vertex is, the three of the mesh's own it lies between, and how much of it is each of theirs. */
    added: Float32Array;
    between: Uint32Array;
    shares: Float32Array;
    /** The mesh's triangles in their order, each as those it was cut into, and for each how many there are now up to its end. */
    indices: Uint32Array;
    ends: Uint32Array;
    /** Per vertex, how sharply the surface bends out there and in: 0 to 1, an edge of 90 degrees 0.75. */
    wear: Float32Array;
    /** False where there was no room or time for triangles as fine as it wants. */
    full: boolean;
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

export interface NativeModule {
    NativeRenderer: {
        create(width: number, height: number): NativeRendererHandle;
        effectNames(): string[];
        releaseDevice(): void;
    };
    MsText: new () => NativeText;
    buildSolid(recipe: string): BuiltSolid;
    wearMesh(positions: Float32Array, normals: Float32Array, indices: Uint32Array, radii: number[], most: number): WornMesh | null;
    measureUvs(positions: Float32Array, normals: Float32Array, uvs: Float32Array, indices: Uint32Array, unit: number[]): Float32Array;
    mergeRings(points: Float32Array, counts: Uint32Array): number[];
    validateShader(kind: number, source: string): string;
    decodeImage(bytes: Uint8Array): Pixels;
    rasterizeSvg(bytes: Uint8Array, width?: number, height?: number): Pixels;
    resizeImage(rgba: Uint8Array, fromWidth: number, fromHeight: number, width: number, height: number): Pixels;
    encodePng(rgba: Uint8Array, width: number, height: number): Uint8Array;
    encodeJpeg(rgba: Uint8Array, width: number, height: number, quality: number): Uint8Array;
}

/** The platform package this machine takes (`npm/<id>`), or `null` where none is built. */
function platformId(): string | null {
    const { platform, arch } = process;
    if (platform === "darwin" && (arch === "arm64" || arch === "x64")) return `darwin-${arch}`;
    if (platform === "win32" && arch === "x64") return "win32-x64-msvc";
    if (platform === "linux" && (arch === "x64" || arch === "arm64")) {
        // glibc reports its version; musl (Alpine) does not, and no musl build ships.
        const report = process.report?.getReport() as { header?: { glibcVersionRuntime?: string } } | undefined;
        return report?.header?.glibcVersionRuntime ? `linux-${arch}-gnu` : null;
    }
    return null;
}

/**
 * The addon from `@motionscript/renderer-native-<id>`, which npm installed as
 * the optional dependency matching this machine; in this repository, the
 * build in `npm/<id>/` when that package is not linked.
 */
function load(): NativeModule {
    const id = platformId();
    if (!id) {
        const libc = process.platform === "linux" ? " (glibc only: musl, as on Alpine, has no build)" : "";
        throw new Error(`@motionscript/renderer-native has no build for ${process.platform}-${process.arch}${libc}.`);
    }
    const require = createRequire(import.meta.url);
    try {
        return require(`@motionscript/renderer-native-${id}`) as NativeModule;
    } catch (fromPackage) {
        if ((fromPackage as { code?: string }).code !== "MODULE_NOT_FOUND") throw fromPackage;
        try {
            return require(`../npm/${id}/ms-renderer-native.node`) as NativeModule;
        } catch {
            throw new Error(`@motionscript/renderer-native needs @motionscript/renderer-native-${id}, which is not installed (npm skips optional dependencies with --omit=optional or --no-optional).`, { cause: fromPackage });
        }
    }
}

export const native: NativeModule = load();
