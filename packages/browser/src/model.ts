import { loadRenderer, type RendererWasmOption } from "./renderer";

/**
 * A model file (`.glb`) with what its large meshes are drawn by saved in it, so that they are there when it is loaded
 * instead of being made then. For a host to call once, when a file is imported: it takes seconds for millions of
 * triangles, in workers, and the file grows by about 16 bytes for each. Gives back the same bytes where there is
 * nothing to save. The file stays an ordinary `.glb` for everything else that reads it.
 */
export async function prepareModel3D(file: Uint8Array, options: RendererWasmOption = {}): Promise<Uint8Array> {
    const renderer = await loadRenderer(options, { gpu: false });
    try {
        return await renderer.prepareModel!(file);
    } finally {
        renderer.dispose?.();
    }
}
