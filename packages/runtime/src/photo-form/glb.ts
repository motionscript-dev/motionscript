import { Stage3DError } from "../stage3d/error";
import type { Mesh } from "./mesh";
import type { FormModel } from "./model";

interface Json { [key: string]: any }

const padded = (length: number) => Math.ceil(length / 4) * 4;

/** One mesh, one material with `relief` (a PNG file) for its normal picture, both called `name`. */
export function formGlb({ position, normal, uv, index }: FormModel, relief: Uint8Array, name = "form"): Uint8Array {
    const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
    position.forEach((v, i) => { low[i % 3] = Math.min(low[i % 3], v); high[i % 3] = Math.max(high[i % 3], v); });
    const parts = [position, normal, uv, index, relief].map((a) => new Uint8Array(a.buffer, a.byteOffset, a.byteLength));
    let end = 0;
    const bufferViews = parts.map((part, i) => { const view = { buffer: 0, byteOffset: end, byteLength: part.byteLength, ...(i < 4 && { target: i === 3 ? 34963 : 34962 }) }; end += padded(part.byteLength); return view; });
    const count = position.length / 3, json = {
        asset: { version: "2.0", generator: "motionscript form" }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ name, mesh: 0 }],
        meshes: [{ name, primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 }, indices: 3, material: 0 }] }],
        materials: [{ name, pbrMetallicRoughness: { baseColorFactor: [0.7, 0.69, 0.66, 1], metallicFactor: 0, roughnessFactor: 0.75 }, normalTexture: { index: 0 } }],
        textures: [{ source: 0, sampler: 0 }], samplers: [{ magFilter: 9729, minFilter: 9987, wrapS: 33071, wrapT: 33071 }], images: [{ bufferView: 4, mimeType: "image/png" }],
        accessors: [
            { bufferView: 0, componentType: 5126, count, type: "VEC3", min: low, max: high }, { bufferView: 1, componentType: 5126, count, type: "VEC3" },
            { bufferView: 2, componentType: 5126, count, type: "VEC2" }, { bufferView: 3, componentType: 5125, count: index.length, type: "SCALAR" },
        ],
        bufferViews, buffers: [{ byteLength: end }],
    };
    const text = new TextEncoder().encode(JSON.stringify(json)), head = padded(text.byteLength), out = new Uint8Array(28 + head + end), to = new DataView(out.buffer);
    [0x46546c67, 2, out.byteLength, head, 0x4e4f534a].forEach((v, i) => to.setUint32(i * 4, v, true));
    out.fill(0x20, 20, 20 + head);
    out.set(text, 20);
    to.setUint32(20 + head, end, true);
    to.setUint32(24 + head, 0x004e4942, true);
    parts.forEach((part, i) => out.set(part, 28 + head + bufferViews[i].byteOffset));
    return out;
}

const PLAIN = "Save it as one .glb file of plain triangles, or write one with `review --component <key> --glb file.glb`.";

/** All triangles of a model file where its nodes put them. */
export function meshOfGlb(file: Uint8Array): Mesh {
    const view = new DataView(file.buffer, file.byteOffset, file.byteLength), wrong = (what: string) => new Stage3DError(`The start form ${what}.`, "INVALID_OPTION", PLAIN);
    if (file.byteLength < 20 || view.getUint32(0, true) !== 0x46546c67) throw wrong("is no .glb file");
    const long = view.getUint32(12, true), json = JSON.parse(new TextDecoder().decode(file.subarray(20, 20 + long))) as Json, data = 28 + long;
    const read = (at: number): { get: (i: number, c: number) => number; count: number } => {
        const { bufferView, byteOffset = 0, componentType, count, type, sparse } = json.accessors[at], from = json.bufferViews?.[bufferView];
        const size = ({ 5121: 1, 5123: 2, 5125: 4, 5126: 4 } as Record<number, number>)[componentType];
        if (!from || sparse || !size) throw wrong("is packed in a way that can't be read here");
        const start = data + (from.byteOffset ?? 0) + byteOffset, step = from.byteStride ?? size * (type === "VEC3" ? 3 : 1);
        return { count, get: (i, c) => { const p = start + i * step + c * size; return componentType === 5126 ? view.getFloat32(p, true) : componentType === 5125 ? view.getUint32(p, true) : componentType === 5123 ? view.getUint16(p, true) : view.getUint8(p); } };
    };
    const at: number[] = [], index: number[] = [];
    const visit = (i: number, above: number[]) => {
        const node: Json = json.nodes[i], world = times(above, node.matrix ?? placed(node));
        for (const { attributes, indices, mode = 4, extensions } of node.mesh === undefined ? [] : json.meshes[node.mesh].primitives) {
            if (extensions?.KHR_draco_mesh_compression) throw wrong("is compressed");
            if (mode !== 4) continue;
            const place = read(attributes.POSITION), base = at.length / 3, order = indices === undefined ? null : read(indices);
            for (let v = 0; v < place.count; v++) { const p = [place.get(v, 0), place.get(v, 1), place.get(v, 2)]; for (let r = 0; r < 3; r++) at.push(world[r] * p[0] + world[4 + r] * p[1] + world[8 + r] * p[2] + world[12 + r]); }
            for (let k = 0; k < (order?.count ?? place.count); k++) index.push(base + (order ? order.get(k, 0) : k));
        }
        for (const child of node.children ?? []) visit(child, world);
    };
    for (const i of json.scenes?.[json.scene ?? 0]?.nodes ?? []) visit(i, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    if (index.length === 0) throw wrong("has no triangles");
    return { at: Float64Array.from(at), index: Uint32Array.from(index) };
}

const times = (a: number[], b: number[]) => Array.from({ length: 16 }, (_, i) => [0, 1, 2, 3].reduce((s, k) => s + a[k * 4 + (i % 4)] * b[Math.floor(i / 4) * 4 + k], 0));

function placed({ translation: t = [0, 0, 0], rotation: [x, y, z, w] = [0, 0, 0, 1], scale: s = [1, 1, 1] }: Json): number[] {
    return [
        (1 - 2 * (y * y + z * z)) * s[0], 2 * (x * y + z * w) * s[0], 2 * (x * z - y * w) * s[0], 0, 2 * (x * y - z * w) * s[1], (1 - 2 * (x * x + z * z)) * s[1], 2 * (y * z + x * w) * s[1], 0,
        2 * (x * z + y * w) * s[2], 2 * (y * z - x * w) * s[2], (1 - 2 * (x * x + y * y)) * s[2], 0, t[0], t[1], t[2], 1,
    ];
}
