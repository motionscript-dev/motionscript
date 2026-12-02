import createDecoder from "draco3d/draco_decoder_nodejs.js";
import wasm from "draco3d/draco_decoder.wasm?base64";
import { bytesOf } from "./gltf";

let loading: Promise<DracoModule> | undefined;

/** A Draco-compressed primitive's indices and attributes (`attributes` names them by id). */
export async function unpackDraco(data: Uint8Array, attributes: Readonly<Record<string, number>>): Promise<{ index: Uint32Array; attributes: Record<string, Float32Array>; joints: Record<string, Uint16Array> }> {
    const draco = await (loading ??= createDecoder({ wasmBinary: bytesOf(`data:;base64,${wasm}`).bytes }));
    const decoder = new draco.Decoder(), mesh = new draco.Mesh();
    const heap = (bytes: number, read: (at: number) => void) => {
        const at = draco._malloc(bytes);
        try {
            read(at);
        } finally {
            draco._free(at);
        }
    };
    try {
        const status = decoder.DecodeArrayToMesh(data, data.length, mesh);
        if (!status.ok() || mesh.ptr === 0) throw new Error(`glTF: Draco: ${status.error_msg()}`);
        const faces = mesh.num_faces(), points = mesh.num_points();
        const index = new Uint32Array(faces * 3);
        heap(index.byteLength, (at) => {
            decoder.GetTrianglesUInt32Array(mesh, index.byteLength, at);
            index.set(new Uint32Array(draco.HEAPF32.buffer, at, index.length));
        });
        const out: Record<string, Float32Array> = {}, joints: Record<string, Uint16Array> = {};
        for (const [name, id] of Object.entries(attributes)) {
            const attribute = decoder.GetAttributeByUniqueId(mesh, id);
            const values = points * attribute.num_components();
            if (name.startsWith("JOINTS_")) {
                const list = (joints[name] = new Uint16Array(values));
                heap(list.byteLength, (at) => {
                    decoder.GetAttributeDataArrayForAllPoints(mesh, attribute, draco.DT_UINT16, list.byteLength, at);
                    list.set(new Uint16Array(draco.HEAPF32.buffer, at, values));
                });
            } else {
                // As floats, a normalized attribute already a fraction.
                const list = (out[name] = new Float32Array(values));
                heap(list.byteLength, (at) => {
                    decoder.GetAttributeDataArrayForAllPoints(mesh, attribute, draco.DT_FLOAT32, list.byteLength, at);
                    list.set(new Float32Array(draco.HEAPF32.buffer, at, values));
                });
            }
        }
        return { index, attributes: out, joints };
    } finally {
        draco.destroy(mesh);
        draco.destroy(decoder);
    }
}
