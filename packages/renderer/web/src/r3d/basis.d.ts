interface BasisKtx2File {
    isValid(): boolean;
    isHDR(): boolean;
    getWidth(): number;
    getHeight(): number;
    getLevels(): number;
    getImageLevelInfo(level: number, layer: number, face: number): { origWidth: number; origHeight: number };
    getImageTranscodedSizeInBytes(level: number, layer: number, face: number, format: number): number;
    startTranscoding(): boolean;
    transcodeImage(out: Uint8Array, level: number, layer: number, face: number, format: number, flags: number, channel0: number, channel1: number): boolean;
    close(): void;
    delete(): void;
}
interface BasisModule {
    KTX2File: new (data: Uint8Array) => BasisKtx2File;
    initializeBasis(): void;
}
declare module "three/examples/jsm/libs/basis/basis_transcoder.js" {
    const create: (options: { wasmBinary: Uint8Array }) => Promise<BasisModule>;
    export default create;
}
