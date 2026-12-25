import type { Loops } from "./loops";
import type { Ring } from "./mesh";

export interface Bend {
    index: Uint32Array;
    /** Six numbers a triangle: what its corners' moves cost, by aa, ab, ac, bb, bc, cc. */
    cost: Float32Array;
}

/** `x` of `(weight + bend + stiff LᵀL) x = right`: moves that come near where vertices are pulled and go together with their neighbours'. */
export function solved(loops: Loops, { start, list }: Ring, weight: Float64Array, right: Float64Array, stiff: number, times: number, from?: Float64Array, bend?: Bend): Float64Array {
    const n = weight.length;
    return loops.with((room, wasm) => {
        const x = room.put(from ?? new Float64Array(n));
        const head = [n, bend ? bend.index.length / 3 : 0, room.put(start), room.put(list), x, room.put(weight), room.put(right), bend ? room.put(bend.index) : 0, bend ? room.put(bend.cost) : 0];
        wasm.moves(room.put(Uint32Array.from(head)), stiff, times);
        return new Float64Array(wasm.memory.buffer, x, n).slice();
    });
}

/** Two pulls together. What the photos' depths say loses its say where it is `far` from what comes out. */
export function movesOf(loops: Loops, ring: Ring, edge: { pull: Float64Array; weight: Float64Array }, depth: { pull: Float64Array; weight: Float64Array } | null, stiff: number, far: number, times = 120): Float64Array {
    const n = edge.weight.length, weight = new Float64Array(n), right = new Float64Array(n);
    let x: Float64Array | undefined;
    for (let round = 0; round < (depth ? 4 : 1); round++) {
        for (let i = 0; i < n; i++) {
            const d = depth ? depth.weight[i] / (x ? (1 + ((x[i] - depth.pull[i]) / far) ** 2) ** 1.5 : 1) : 0;
            weight[i] = edge.weight[i] + d + 1e-4;
            right[i] = edge.weight[i] * edge.pull[i] + (depth ? d * depth.pull[i] : 0);
        }
        x = solved(loops, ring, weight, right, stiff, times, x);
    }
    return x!;
}

/** The surface as evenly bent as it can be where `weight` is small, and where it was where that is large: three numbers a vertex. */
export function faired(loops: Loops, at: Float64Array, ring: Ring, weight: Float64Array, times: number): Float64Array {
    const n = weight.length, out = new Float64Array(at.length);
    for (let c = 0; c < 3; c++) {
        const v = new Float64Array(n), right = new Float64Array(n);
        for (let i = 0; i < n; i++) { v[i] = at[i * 3 + c]; right[i] = v[i] * weight[i]; }
        const x = solved(loops, ring, weight, right, 1, times, v);
        for (let i = 0; i < n; i++) out[i * 3 + c] = x[i];
    }
    return out;
}

/** A mean of what is known around each vertex, wider with `times`: up to three lists at once, and last how much is known there. */
export function knownAround(loops: Loops, { start, list }: Ring, lists: readonly ArrayLike<number>[], weight: ArrayLike<number>, times: number): { means: Float32Array[]; weight: Float32Array } {
    const n = weight.length, all = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) { for (let c = 0; c < lists.length; c++) all[i * 4 + c] = lists[c][i] * weight[i]; all[i * 4 + 3] = weight[i]; }
    return loops.with((room, wasm) => {
        const at = room.put(all);
        wasm.ease(at, n, room.put(start), room.put(list), 0.6, times);
        const out = room.floats(at, n * 4), means = lists.map(() => new Float32Array(n)), sum = new Float32Array(n);
        for (let i = 0; i < n; i++) { const w = out[i * 4 + 3]; sum[i] = w; for (let c = 0; c < lists.length; c++) means[c][i] = out[i * 4 + c] / Math.max(w, 1e-7); }
        return { means, weight: sum };
    });
}
