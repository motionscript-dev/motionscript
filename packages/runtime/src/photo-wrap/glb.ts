import { Stage3DError } from "../stage3d/error";

interface Json { [key: string]: any }

const HOW = "Save it as one .glb file with everything in it.";

/**
 * A model file with photographs for the colour of its parts: `colors` by the `key` of a mesh, or by the name of the node (of
 * the material where a node has several) for all of that name, each a JPEG or PNG file laid out by the part's own UVs. All else of the file stays, its normal
 * pictures too; colours by vertex go, which would tint the photographs.
 */
export function colourGlb(file: Uint8Array, colors: ReadonlyMap<string, Uint8Array>): Uint8Array {
    const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
    if (file.byteLength < 20 || view.getUint32(0, true) !== 0x46546c67) throw new Stage3DError("Photos can be laid into a .glb file only.", "INVALID_OPTION", HOW);
    let json: Json | null = null, bin = new Uint8Array(0);
    for (let at = 12; at + 8 <= file.byteLength;) {
        const length = view.getUint32(at, true), kind = view.getUint32(at + 4, true), chunk = file.subarray(at + 8, at + 8 + length);
        if (kind === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(chunk)) as Json;
        if (kind === 0x004e4942) bin = chunk as typeof bin;
        at += 8 + length + (length % 4 ? 4 - (length % 4) : 0);
    }
    if (!json || json.buffers?.[0]?.uri !== undefined) throw new Stage3DError("This .glb file keeps its data elsewhere.", "INVALID_OPTION", HOW);

    const added: Uint8Array[] = [], left = new Set(colors.keys()), textures = new Map<Uint8Array, number>();
    let end = padded(bin.byteLength);
    const list = (key: string): Json[] => (json[key] ??= []);
    const textureOf = (name: string): number => {
        const data = colors.get(name)!;
        let at = textures.get(data);
        left.delete(name);
        if (at === undefined) {
            list("bufferViews").push({ buffer: 0, byteOffset: end, byteLength: data.byteLength });
            list("images").push({ bufferView: json.bufferViews.length - 1, mimeType: data[0] === 0x89 ? "image/png" : "image/jpeg" });
            list("samplers").push({ magFilter: 9729, minFilter: 9987, wrapS: 33071, wrapT: 33071 });
            list("textures").push({ source: json.images.length - 1, sampler: json.samplers.length - 1 });
            added.push(data);
            end += padded(data.byteLength);
            textures.set(data, (at = json.textures.length - 1));
        }
        return at;
    };
    const { nodes = [], meshes = [] } = json as { nodes?: Json[]; meshes?: Json[] };
    nodes.forEach((node, i) => {
        const mesh = meshes[node.mesh];
        if (!mesh) return;
        const single = new Set(mesh.primitives.map((primitive: Json) => primitive.material)).size === 1;
        let changed = false, count = 0;
        const primitives = mesh.primitives.map((primitive: Json) => {
            const key = primitive.attributes?.POSITION === undefined ? "" : `review:mesh:${i}:${count++}`;
            const old: Json = json.materials?.[primitive.material] ?? {}, name = colors.has(key) ? key : single ? node.name ?? `review:node:${i}` : old.name ?? `review:material:${primitive.material}`;
            if (!colors.has(name)) return primitive;
            changed = true;
            const pbr: Json = old.pbrMetallicRoughness ?? {}, { COLOR_0: _, ...attributes } = primitive.attributes;
            list("materials").push({ ...old, pbrMetallicRoughness: {
                ...pbr, baseColorTexture: { index: textureOf(name) }, baseColorFactor: [1, 1, 1, pbr.baseColorFactor?.[3] ?? 1], ...(!pbr.metallicRoughnessTexture && { metallicFactor: 0 }),
            } });
            return { ...primitive, attributes, material: json.materials.length - 1 };
        });
        // Another node may show the same mesh without it.
        if (changed) { meshes.push({ ...mesh, primitives }); node.mesh = meshes.length - 1; }
    });
    if (left.size > 0) throw new Stage3DError(`The file has no part called ${[...left].map((name) => `"${name}"`).join(", ")}.`, "UNKNOWN_NODE", "Give each mesh of it a node, and each material a name.");

    json.buffers = [{ ...json.buffers?.[0], byteLength: end }, ...(json.buffers ?? []).slice(1)];
    const text = new TextEncoder().encode(JSON.stringify(json)), head = padded(text.byteLength), out = new Uint8Array(28 + head + end), to = new DataView(out.buffer);
    [0x46546c67, 2, out.byteLength, head, 0x4e4f534a].forEach((v, i) => to.setUint32(i * 4, v, true));
    out.fill(0x20, 20, 20 + head);
    out.set(text, 20);
    to.setUint32(20 + head, end, true);
    to.setUint32(24 + head, 0x004e4942, true);
    out.set(bin, 28 + head);
    let at = 28 + head + padded(bin.byteLength);
    for (const data of added) { out.set(data, at); at += padded(data.byteLength); }
    return out;
}

const padded = (length: number) => Math.ceil(length / 4) * 4;
