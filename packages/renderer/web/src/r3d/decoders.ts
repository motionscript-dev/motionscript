// The libraries that unpack a model's compressed parts, each loaded the first time a file needs it.

import type { ModelDecoders } from "./gltf";

export const modelDecoders: ModelDecoders = {
    async meshopt(count, stride, data, mode, filter) {
        const { MeshoptDecoder } = await import("meshoptimizer/decoder");
        await MeshoptDecoder.ready;
        const out = new Uint8Array(count * stride);
        MeshoptDecoder.decodeGltfBuffer(out, count, stride, data, mode, filter);
        return out;
    },
    async draco(data, attributes) {
        const { unpackDraco } = await import("./draco");
        return unpackDraco(data, attributes);
    },
};
