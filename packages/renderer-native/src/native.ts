import { createRequire } from "node:module";

/** Premultiplied, sRGB-encoded RGBA8 rows: what `uploadRgba` takes and the decoders return. */
export interface Pixels {
    width: number;
    height: number;
    data: Uint8Array;
}

export interface NativeRendererHandle {
    adapterInfo(): string;
    apply(words: Uint32Array): void;
    resize(width: number, height: number): void;
    registerFont(bytes: Uint8Array, family: string): number;
    uploadRgba(id: number, width: number, height: number, rgba: Uint8Array, mipmaps: boolean): void;
    setScene3D(id: number, width: number, height: number, words: Uint32Array): void;
    setSurface(id: number, root: number, width: number, height: number): void;
    scene3DBind(scene: number, tex: number, image: number, srgb: boolean): void;
    scene3DPixels(scene: number, tex: number, rgba: Uint8Array, width: number, height: number, srgb: boolean): void;
    scene3DSkipped(id: number): string[];
    freeImage(id: number): void;
    measureText(text: string, size: number, family: string, weight: number, letterSpacing: number, slant: number): number[];
    textBlockLayout(id: number): number[];
    setOptions(linear: boolean, dither: boolean): void;
    shaderAdd(id: number, kind: number, source: string): string;
    shaderBuild(id: number): void;
    shaderRemove(id: number): void;
    shaderFormats(kind: number): string[];
    invalidate(): void;
    readPixels(downsample?: number): Uint8Array;
    waitGpu(): void;
    stats(): number[];
    free(): void;
}

export interface NativeText {
    registerFont(bytes: Uint8Array, family: string): number;
    setFamilyFallbacks(family: string, ids: Uint32Array): void;
    setDefaultFallbacks(ids: Uint32Array): void;
    measureText(text: string, size: number, family: string, weight: number, letterSpacing: number, slant: number): number[];
    layout(text: string, runs: Float32Array, families: string, lineHeight: number, align: number, maxWidth: number, boxWidth: number): number[];
    textBlock(text: string, runs: Float32Array, families: string, fontSize: number, minFontSize: number, lineHeight: number, align: number, valign: number, wrap: boolean, width: number, height: number): number[];
    glyphPath(font: number, glyph: number, size: number, weight: number): number[];
    textOnPath(text: string, runs: Float32Array, families: string, lineHeight: number, align: number, points: Float32Array): number[];
}

export interface NativeModule {
    NativeRenderer: {
        create(width: number, height: number): NativeRendererHandle;
        effectNames(): string[];
        releaseDevice(): void;
    };
    MsText: new () => NativeText;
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
