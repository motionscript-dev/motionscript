// The renderer's WASM and the GPU device that every surface on a page shares.

import init, { Renderer } from "../pkg/ms_renderer.js";

let wasm: Promise<{ memory: WebAssembly.Memory }> | null = null;

/** Loads the renderer's WASM once; `url` overrides where it is served from. The first call wins. */
export function loadRendererWasm(url?: string | URL): Promise<{ memory: WebAssembly.Memory }> {
    wasm ??= init(url ? { module_or_path: url } : undefined) as unknown as Promise<{ memory: WebAssembly.Memory }>;
    return wasm;
}

let device: Promise<void> | null = null;

/**
 * Gets the GPU device every renderer on the page shares (gpu.rs `prewarm`).
 * Every `init` waits on it, so two surfaces mounting together ask once; a
 * failure is forgotten, so the next mount asks again.
 */
export function prewarmDevice(): Promise<void> {
    device ??= loadRendererWasm().then(() => Renderer.prewarm()).catch((e) => {
        device = null;
        throw e;
    });
    return device;
}

/** Forgets the shared device (lost), so the next `prewarmDevice` or mount asks for a new one. */
export function forgetDevice(): void {
    device = null;
    if (wasm) Renderer.forget_device();
}
