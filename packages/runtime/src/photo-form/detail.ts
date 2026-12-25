import type { Mesh } from "./mesh";

/** Two opposite corners of a box. */
export interface Box { min: readonly number[]; max: readonly number[] }

/** How far a finer part's rim reaches beyond its box, as a share of the box's diagonal. */
const RIM = 0.08;

/** 1 in the box, less and less beside it and 0 beyond, so that what is made finer there ends without a seam. */
export function shareIn({ min, max }: Box, at: ArrayLike<number>): Float64Array {
    const rim = RIM * Math.hypot(...max.map((v, c) => v - min[c]));
    return Float64Array.from({ length: at.length / 3 }, (_, i) => {
        const far = Math.hypot(...min.map((low, c) => Math.max(low - at[i * 3 + c], 0, at[i * 3 + c] - max[c])));
        return Math.max(0, 1 - far / rim);
    });
}

/** Every triangle in four where `share` is above 0, and those beside in two, so that a closed surface stays closed. `also` are numbers of the vertices, carried over. */
export function finerIn({ at, index }: Mesh, share: Float64Array, ...also: Float64Array[]): { mesh: Mesh; also: Float64Array[] } {
    const n = share.length, middles = new Map<number, number>(), ends: number[] = [], out: number[] = [];
    const middle = (a: number, b: number) => {
        const key = Math.min(a, b) * n + Math.max(a, b), known = middles.get(key);
        if (known !== undefined) return known;
        middles.set(key, n + ends.length / 2);
        ends.push(a, b);
        return n + ends.length / 2 - 1;
    };
    for (let t = 0; t < index.length; t += 3) {
        const v = [index[t], index[t + 1], index[t + 2]], out0 = v.findIndex((i) => share[i] === 0), count = v.filter((i) => share[i] > 0).length;
        if (count < 2) { out.push(v[0], v[1], v[2]); continue; }
        if (count === 2) { const [a, b, c] = [v[out0], v[(out0 + 1) % 3], v[(out0 + 2) % 3]], m = middle(b, c); out.push(a, b, m, a, m, c); continue; }
        const [a, b, c] = v, ab = middle(a, b), bc = middle(b, c), ca = middle(c, a);
        out.push(a, ab, ca, b, bc, ab, c, ca, bc, ab, bc, ca);
    }
    const more = (from: Float64Array, size: number) => {
        const to = new Float64Array(from.length + (ends.length / 2) * size);
        to.set(from);
        for (let k = 0; k < ends.length; k += 2) for (let c = 0; c < size; c++) to[from.length + (k / 2) * size + c] = (from[ends[k] * size + c] + from[ends[k + 1] * size + c]) / 2;
        return to;
    };
    return { mesh: { at: more(at, 3), index: Uint32Array.from(out) }, also: also.map((v) => more(v, 1)) };
}
