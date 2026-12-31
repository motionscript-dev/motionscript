import createBasis from "three/examples/jsm/libs/basis/basis_transcoder.js";
import wasm from "three/examples/jsm/libs/basis/basis_transcoder.wasm?base64";
import { bytesOf } from "./gltf";
import type { Pixels } from "./glb-pictures";

const RGBA32 = 13;

let loading: Promise<BasisModule> | undefined;

/** A KTX2 file's largest level no longer than `maxEdge` px, its first row at the top. */
export async function unpackKtx2(data: Uint8Array, maxEdge: number): Promise<Pixels> {
    const basis = await (loading ??= createBasis({ wasmBinary: bytesOf(`data:;base64,${wasm}`).bytes }).then((m) => {
        m.initializeBasis();
        return m;
    }));
    const file = new basis.KTX2File(data);
    try {
        if (!file.isValid() || !file.getLevels()) throw new Error("KTX2: only pictures packed with Basis Universal (ETC1S or UASTC) can be read");
        if (file.isHDR()) throw new Error("KTX2: a picture of bright light can't be read: use .hdr or .exr");
        let level = 0;
        while (level < file.getLevels() && Math.max(file.getWidth(), file.getHeight()) >> level > maxEdge) level++;
        if (level === file.getLevels()) throw new Error(`KTX2: ${file.getWidth()} × ${file.getHeight()} px is over the ${maxEdge} px a picture may have, and the file holds no smaller one`);
        const { origWidth: width, origHeight: height } = file.getImageLevelInfo(level, 0, 0);
        const out = new Uint8Array(file.getImageTranscodedSizeInBytes(level, 0, 0, RGBA32));
        if (!file.startTranscoding() || !file.transcodeImage(out, level, 0, 0, RGBA32, 0, -1, -1)) throw new Error("KTX2: the picture is damaged");
        return { width, height, data: out };
    } finally {
        file.close();
        file.delete();
    }
}
