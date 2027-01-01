// Saves the clusters of a model file's large meshes in it, so that they are there when it is loaded (docs-3d-clusters.md).

import type { KeptClusters } from "./clusters";
import { modelDecoders } from "./decoders";
import { geometryWords } from "./geometry-table";
import { CLUSTERS, CLUSTERS_VERSION, container, type Json, readGltf } from "./gltf";

/** The clusters of a geometry of the scene stream; null for one that is always drawn whole, and for one whose key is among `had`. */
export type MeshClusters = (words: Uint32Array, had: string[]) => KeptClusters | null | Promise<KeptClusters | null>;

const padded = (length: number) => Math.ceil(length / 4) * 4;

/** The views of a file whose data is `end` long, and where that ends, without the clusters of another version where those are last, as they were put. */
function withoutOld(json: Json, end: number): { views: Json[]; end: number } {
    const views: Json[] = [...(json.bufferViews ?? [])], saved = json.extensions?.[CLUSTERS];
    if (!saved || saved.version === CLUSTERS_VERSION) return { views, end };
    for (const i of ((saved.meshes ?? []) as Json[]).map((m) => m.bufferView as number).sort((a, b) => b - a)) {
        const { byteOffset = 0, byteLength } = views[i] ?? {};
        if (i !== views.length - 1 || byteOffset + byteLength !== end) break;
        views.pop();
        end = byteOffset;
    }
    return { views, end };
}

/**
 * `file` with what its large meshes are drawn by. The same bytes where it has none, or has it all, or isn't one `.glb`
 * with everything in it.
 */
export async function withClusters(file: Uint8Array, clustersOf: MeshClusters): Promise<Uint8Array> {
    const { json, bin } = container(file);
    if (!bin || !json.buffers?.length || json.buffers.some((b: { uri?: string }) => b.uri !== undefined)) return file;
    const model = await readGltf(file, { decoders: modelDecoders, file: async () => new Uint8Array(0), image: async () => "" });
    const had = model.clusters?.map((c) => c.key) ?? [], added = new Map<string, Uint32Array>();
    for (const { geometry, kind } of model.meshes.flatMap((m) => m.primitives)) {
        // One without normals is drawn facet by facet, and one that bends by its joints: whole, both.
        if (kind !== "mesh" || !geometry.normal || geometry.skin || geometry.morphs?.length) continue;
        const made = await clustersOf(geometryWords(geometry), had);
        if (made && !had.includes(made.key)) added.set(made.key, made.list);
    }
    if (added.size === 0) return file;

    const kept = withoutOld(json, bin.byteLength), { views } = kept;
    let end = padded(kept.end);
    const lists = [...added].map(([key, list]) => {
        const at = end;
        end += list.byteLength;
        return { key, at, bytes: new Uint8Array(list.buffer, list.byteOffset, list.byteLength) };
    });
    const meshes = [...(had.length > 0 ? json.extensions[CLUSTERS].meshes : []), ...lists.map(({ key, at, bytes }) => ({ key, bufferView: views.push({ buffer: 0, byteOffset: at, byteLength: bytes.byteLength }) - 1 }))];
    const text = new TextEncoder().encode(JSON.stringify({
        ...json,
        buffers: [{ ...json.buffers[0], byteLength: end }, ...json.buffers.slice(1)],
        bufferViews: views,
        extensions: { ...json.extensions, [CLUSTERS]: { version: CLUSTERS_VERSION, meshes } },
        extensionsUsed: [...new Set([...(json.extensionsUsed ?? []), CLUSTERS])],
    }));
    const head = padded(text.byteLength), from = 28 + head, out = new Uint8Array(from + end), to = new DataView(out.buffer);
    [0x46546c67, 2, out.byteLength, head, 0x4e4f534a].forEach((v, i) => to.setUint32(i * 4, v, true));
    out.fill(0x20, 20, 20 + head);
    out.set(text, 20);
    to.setUint32(20 + head, end, true);
    to.setUint32(24 + head, 0x004e4942, true);
    out.set(bin.subarray(0, kept.end), from);
    for (const { at, bytes } of lists) out.set(bytes, from + at);
    return out;
}
