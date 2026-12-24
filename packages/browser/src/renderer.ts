import { createWgpuRenderer, isWgpuSupported, type WgpuRenderer } from "@motionscript/renderer";
import { loadAssetBytes, localAssetBytes } from "./asset-bytes";
import { browserVideos } from "./videos";

/** Where the renderer's WebAssembly is served, for every entry that draws. */
export interface RendererWasmOption {
    /** URL of `ms_renderer_bg.wasm`; defaults to beside `@motionscript/renderer`'s module, which a bundler resolves. */
    rendererWasmUrl?: string | URL;
    /** URL of `ms_model.wasm`, loaded for the first `Solid` that is more than a plain shape; defaults to beside the same module. */
    modelerWasmUrl?: string | URL;
}

/** Those of `options`, for an entry that hands them on to another. */
export function wasmOf({ rendererWasmUrl, modelerWasmUrl }: RendererWasmOption): RendererWasmOption {
    return { rendererWasmUrl, modelerWasmUrl };
}

/**
 * This browser cannot run the WebGPU renderer: no `navigator.gpu`, or no
 * adapter behind it. Every entry that draws (an engine, a still, an export,
 * a timeline's audio mix) rejects with it before drawing anything.
 */
export class WebGpuUnavailableError extends Error {
    constructor() {
        super("Motion Script draws with WebGPU, and this browser has no WebGPU adapter.");
        this.name = "WebGpuUnavailableError";
    }
}

/**
 * The renderer every entry draws with, or {@link WebGpuUnavailableError}.
 * `gpu: false` is for an entry that only measures text, which needs no device.
 */
export async function loadRenderer(options: RendererWasmOption = {}, { gpu = true } = {}): Promise<WgpuRenderer> {
    if (gpu && !(await isWgpuSupported())) throw new WebGpuUnavailableError();
    return createWgpuRenderer({ wasmUrl: options.rendererWasmUrl, modelerUrl: options.modelerWasmUrl, loadBytes: loadAssetBytes, localBytes: localAssetBytes, videos: browserVideos });
}
