interface DracoAttribute {
    num_components(): number;
}
interface DracoMesh {
    ptr: number;
    num_faces(): number;
    num_points(): number;
}
interface DracoDecoder {
    DecodeArrayToMesh(data: Uint8Array, size: number, mesh: DracoMesh): { ok(): boolean; error_msg(): string };
    GetTrianglesUInt32Array(mesh: DracoMesh, bytes: number, at: number): boolean;
    GetAttributeByUniqueId(mesh: DracoMesh, id: number): DracoAttribute;
    GetAttributeDataArrayForAllPoints(mesh: DracoMesh, attribute: DracoAttribute, type: number, bytes: number, at: number): boolean;
}
interface DracoModule {
    Decoder: new () => DracoDecoder;
    Mesh: new () => DracoMesh;
    DT_UINT16: number;
    DT_FLOAT32: number;
    HEAPF32: Float32Array;
    _malloc(bytes: number): number;
    _free(at: number): void;
    destroy(object: unknown): void;
}
declare module "draco3d/draco_decoder_nodejs.js" {
    export default function createDecoder(options: { wasmBinary: Uint8Array }): Promise<DracoModule>;
}
declare module "*?base64" {
    const text: string;
    export default text;
}
