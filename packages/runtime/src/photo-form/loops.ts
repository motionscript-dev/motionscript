import { LOOPS } from "./loops.wasm";

interface Exports {
    memory: WebAssembly.Memory;
    reserve(bytes: number): number;
    release(at: number, bytes: number): void;
    find_depths(head: number, numbers: number): void;
    ease(values: number, count: number, start: number, list: number, share: number, times: number): void;
    moves(head: number, stiff: number, times: number): void;
}

/** The long loops, compiled from Rust (`packages/renderer/crates/photo`). */
export class Loops {
    private constructor(private readonly wasm: Exports) {}

    static async load(): Promise<Loops> {
        const bytes = Uint8Array.from(atob(LOOPS), (c) => c.charCodeAt(0));
        const { instance } = await WebAssembly.instantiate(bytes, {});
        return new Loops(instance.exports as unknown as Exports);
    }

    /** Runs `work` with a place for lists in the memory both see; all of it is free again after. Read results before `work` ends. */
    with<T>(work: (room: Room, wasm: Exports) => T): T {
        const taken: [number, number][] = [], { wasm } = this;
        const place = (bytes: number) => { const at = wasm.reserve(bytes) >>> 0; taken.push([at, bytes]); return at; };
        try {
            return work({
                put: (list) => { const at = place(list.byteLength); new Uint8Array(wasm.memory.buffer, at, list.byteLength).set(new Uint8Array(list.buffer, list.byteOffset, list.byteLength)); return at; },
                blank: (bytes) => place(bytes),
                floats: (at, count) => new Float32Array(wasm.memory.buffer, at, count),
            }, wasm);
        } finally {
            for (const [at, bytes] of taken) wasm.release(at, bytes);
        }
    }
}

export interface Room {
    /** Copies a list in, and says where it is. */
    put(list: ArrayBufferView): number;
    blank(bytes: number): number;
    /** As it is now: a list from before anything more was put in may be gone. */
    floats(at: number, count: number): Float32Array;
}
