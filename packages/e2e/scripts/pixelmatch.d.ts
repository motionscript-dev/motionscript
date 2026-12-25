declare module 'pixelmatch' {
    /** How many pixels differ; draws them into `diff`. */
    export default function pixelmatch(a: Uint8Array, b: Uint8Array, diff: Uint8Array | null, width: number, height: number, options?: { threshold?: number; includeAA?: boolean }): number;
}
