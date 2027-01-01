// @motionscript/renderer: the wgpu renderer that @motionscript/browser's
// createBrowserEngine() draws with. Hosts use that entry; this one is for it.

import type { MeasureContext2D, PlatformDeps, PrepareShadersOptions, ShaderList, Size2D } from "@motionscript/core";
import { HostRenderContext, type HostSurface, NativeExportContext } from "../native/context";
import { StreamWriter } from "../native/recorder";
import { loadRendererWasm, prewarmDevice } from "../backend-wgpu";
import { mesh_for_clusters3d } from "../../pkg/ms_renderer.js";
import { clusters } from "../r3d/clusters";
import { withClusters } from "../r3d/model-file";
import { type BuildSolid, setModelerUrl } from "../r3d/modeler";
import { type LocalBytes, type Shaper, WgpuStorageAdapter } from "./storage";
import type { ImageDecoder } from "./images";
import { ShadersAhead } from "./shaders-ahead";
import type { VideoOpener } from "./videos";
import { type RenderContextOptions, WgpuSurfaceContext } from "./surface";
import { measureContextFor } from "./text";

export { modelInfo3D, sceneGlb, solidMesh } from "./scene";
export { withClusters } from "../r3d/model-file";
export type { MeshClusters } from "../r3d/model-file";
export type { GlbFile } from "../r3d/glb";
export { onWgpuEvent } from "./faults";
export type { WgpuEvent } from "./faults";
export { ShaderPreview, validateShader, WGSL_PRELUDE } from "./shader-preview";
export type { ShaderDiagnostic, ShaderField, ShaderPreviewInput, ShaderReport, ShaderScope, ShaderStatus } from "./shader-preview";
export type { RenderContextOptions, WgpuStorageAdapter, WgpuSurfaceContext, NativeExportContext, HostRenderContext, HostSurface, Shaper, ImageDecoder };
export type { DecodedSource, VectorImage } from "./images";
export type { OpenedVideo, VideoAccess, VideoOpener } from "./videos";
export type { FrameSource, ReaderSample } from "./video";
export type { RgbaImage } from "../doc";

export interface WgpuRendererOptions {
    /** Where `ms_renderer_bg.wasm` is served; defaults to beside this module. */
    wasmUrl?: string | URL;
    /** Where `ms_model.wasm` is served, which is loaded for the first solid that is more than a plain shape; defaults to beside this module. */
    modelerUrl?: string | URL;
    /** Fetches an asset's bytes (images, video, audio, fonts); defaults to `fetch`, rejecting on a failed response. */
    loadBytes?: (src: string) => Promise<Blob>;
    /** The bytes the host already holds for a source, or `null`; a video it holds none of is streamed from its URL. */
    localBytes?: LocalBytes;
    /** How a video clip is opened for frame reads: `@motionscript/browser` passes mediabunny over WebCodecs. */
    videos: VideoOpener;
}

/** What a platform draws a session's frames with, and the storage and measurement they read from. */
export interface WgpuRenderer {
    createStorageAdapter(deps: PlatformDeps): WgpuStorageAdapter;
    createRenderContext(storage: WgpuStorageAdapter, options?: RenderContextOptions): WgpuSurfaceContext;
    createMeasureContext(storage: WgpuStorageAdapter): MeasureContext2D;
    prepareShaders?(list: ShaderList, options?: PrepareShadersOptions): Promise<void>;
    /** See `@motionscript/browser`'s `prepareModel3D`. */
    prepareModel?(file: Uint8Array): Promise<Uint8Array>;
    dispose?(): void;
}

let supported: Promise<boolean> | null = null;

/** Whether this browser can run the renderer (WebGPU with an adapter). Asked once per page: every entry that draws asks it. */
export function isWgpuSupported(): Promise<boolean> {
    supported ??= (async () => {
        const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
        if (!gpu) return false;
        try {
            return (await gpu.requestAdapter()) != null;
        } catch {
            return false;
        }
    })();
    return supported;
}

/**
 * Loads the renderer's WASM. Rejects where WebGPU is unavailable only once a
 * surface mounts; check {@link isWgpuSupported} first.
 */
export async function createWgpuRenderer(options: WgpuRendererOptions): Promise<WgpuRenderer> {
    if (options.modelerUrl) setModelerUrl(options.modelerUrl);
    await loadRendererWasm(options.wasmUrl);
    // Started, not awaited: the device comes up while the host loads fonts and
    // builds its document, and the first mount waits for what is left.
    prewarmDevice().catch(() => {});
    const { loadBytes, localBytes, videos } = options;
    const ahead = new ShadersAhead();
    return {
        createStorageAdapter({ catalog, viewport, fps }: PlatformDeps): WgpuStorageAdapter {
            return new WgpuStorageAdapter(catalog, viewport, fps, { loadBytes, localBytes, videos });
        },
        createRenderContext(storage: WgpuStorageAdapter, options?: RenderContextOptions): WgpuSurfaceContext {
            return new WgpuSurfaceContext(storage, storage.size, options);
        },
        createMeasureContext(storage: WgpuStorageAdapter): MeasureContext2D {
            return measureContextFor(storage);
        },
        prepareShaders: (list, options) => ahead.prepare(list, options),
        prepareModel: (file) => withClusters(file, async (words, had) => {
            const mesh = mesh_for_clusters3d(words);
            if (!mesh) return null;
            const key = mesh.key();
            if (had.includes(key)) {
                mesh.free();
                return null;
            }
            const made = clusters.get({ key, part: mesh.part(), lists: () => [mesh.positions(), mesh.normals(), mesh.uvs(), mesh.colors(), mesh.indices()] });
            mesh.free();
            const list = await made;
            return list && { key, list };
        }),
        dispose: () => ahead.stop(),
    };
}

/**
 * Experimental: a render context that records the export stream for a native
 * host process (`ms-renderer`'s `replay`, feature `native`) instead of
 * drawing. `size` is the render target in pixels; `effects` the host
 * renderer's built-in effect names in its index order.
 */
export function createNativeExportContext(storage: WgpuStorageAdapter, options: { viewport: Size2D; effects: readonly string[]; size: { width: number; height: number } }): NativeExportContext {
    return new NativeExportContext(storage, options.viewport, new StreamWriter(), options.effects, options.size);
}

export { NATIVE_RECORD, STREAM_VERSION as NATIVE_STREAM_VERSION } from "../native/recorder";

export interface HostRendererOptions {
    /** A renderer `width`×`height` px with the WASM `Renderer`'s surface, and its delta memory (`@motionscript/renderer-native`'s `NativeRenderer`). */
    createSurface(width: number, height: number): HostSurface;
    /** Text shaping for core's measurement (`@motionscript/renderer-native`'s `MsText`). */
    createShaper(): Shaper;
    /** The solid modeler (`@motionscript/renderer-native`'s `buildSolid`). */
    buildSolid: BuildSolid;
    /** Image decoders returning premultiplied pixels. */
    images: ImageDecoder;
    /** Opens video clips for frame reads, yielding pixels. */
    videos: VideoOpener;
    /** Fetches an asset's bytes. */
    loadBytes(src: string): Promise<Blob>;
}

/** A {@link WgpuRenderer} for a host with no browser: no WASM, no canvas; frames are read back from its contexts. */
export interface HostRenderer extends Omit<WgpuRenderer, "createRenderContext"> {
    /** `size` is the render target in pixels; set it per frame with `setSize`. Defaults to the viewport. */
    createRenderContext(storage: WgpuStorageAdapter, size?: { width: number; height: number }): HostRenderContext;
}

/**
 * The renderer for a host that draws natively (Node): the same storage,
 * adapter and backend as a page, over a renderer, shaper and decoders the
 * host supplies. Loads no WASM.
 */
export function createHostRenderer(options: HostRendererOptions): HostRenderer {
    const { createSurface, createShaper, buildSolid, images, videos, loadBytes } = options;
    return {
        createStorageAdapter({ catalog, viewport, fps }: PlatformDeps): WgpuStorageAdapter {
            return new WgpuStorageAdapter(catalog, viewport, fps, { loadBytes, images, videos, createShaper, buildSolid });
        },
        createRenderContext(storage: WgpuStorageAdapter, size = storage.size): HostRenderContext {
            return new HostRenderContext(storage, storage.size, createSurface(size.width, size.height), size);
        },
        createMeasureContext(storage: WgpuStorageAdapter): MeasureContext2D {
            return measureContextFor(storage);
        },
    };
}
