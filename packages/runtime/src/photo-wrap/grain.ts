/** The fine detail of a well seen piece of surface, seen straight on: how much lighter or darker each pixel is than what is around it, as logarithms of red, green and blue. */
export interface Grain {
    size: number;
    data: Float32Array;
}

const random = (x: number, y: number, k: number) => {
    let h = (x * 374761393 + y * 668265263 + k * 1274126177) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

/**
 * More of the same grain at any place, with no repeats: patches of it from chance places, three over each other with
 * soft seams, and as strong as one alone where they meet (after Heitz and Neyret's by-example noise, 2018). Adds
 * `share` of it to `out`.
 */
export function moreOf({ size, data }: Grain, x: number, y: number, seed: number, share: number, out: Float64Array): void {
    const long = size * 0.38, u = x / long, v = y / long;
    // Into a grid of triangles.
    const s = u - v * 0.57735027, t = v * 1.15470054, i = Math.floor(s), j = Math.floor(t), a = s - i, b = t - j, upper = a + b > 1;
    const corners = upper ? [[i + 1, j + 1, a + b - 1], [i + 1, j, 1 - b], [i, j + 1, 1 - a]] : [[i, j, 1 - a - b], [i + 1, j, a], [i, j + 1, b]];
    let all = 0, square = 0;
    const weights = corners.map(([, , w]) => { const p = w ** 5; all += p; return p; });
    for (const w of weights) square += (w / all) ** 2;
    const by = share / Math.sqrt(square) / all, room = size - 2 * long - 3;
    corners.forEach(([p, q], k) => {
        if (weights[k] < all * 0.002) return;
        const px = (u - (p + q * 0.5)) * long + long + 1 + random(p, q, seed) * room, py = (v - q * 0.8660254) * long + long + 1 + random(p, q, seed + 1) * room;
        const cx = Math.min(size - 2, Math.max(0, Math.floor(px))), cy = Math.min(size - 2, Math.max(0, Math.floor(py))), fx = px - cx, fy = py - cy, at = (cy * size + cx) * 3;
        for (let c = 0; c < 3; c++) {
            out[c] += weights[k] * by * ((data[at + c] * (1 - fx) + data[at + 3 + c] * fx) * (1 - fy) + (data[at + size * 3 + c] * (1 - fx) + data[at + size * 3 + 3 + c] * fx) * fy);
        }
    });
}

/** The mean of channel `c` within `reach` pixels of each. */
function around({ size, data }: Grain, c: number, reach: number): Float32Array {
    const row = size + 1, sums = new Float64Array(row * row), out = new Float32Array(size * size);
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) sums[(y + 1) * row + x + 1] = data[(y * size + x) * 3 + c] + sums[y * row + x + 1] + sums[(y + 1) * row + x] - sums[y * row + x];
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
        const x0 = Math.max(0, x - reach), x1 = Math.min(size, x + reach + 1), y0 = Math.max(0, y - reach), y1 = Math.min(size, y + reach + 1);
        out[y * size + x] = (sums[y1 * row + x1] - sums[y0 * row + x1] - sums[y1 * row + x0] + sums[y0 * row + x0]) / ((x1 - x0) * (y1 - y0));
    }
    return out;
}

/**
 * `grain` without what is as large as its patches, which would show where each begins, and without what is rare in it:
 * a crease of the form comes back as dents all over, while the cracks of bark are what is usual there.
 */
export function evenGrain({ size, data }: Grain): Grain {
    const out = new Float32Array(data.length);
    for (let c = 0; c < 3; c++) {
        const mean = around({ size, data }, c, Math.max(2, Math.round(size * 0.09)));
        for (let i = 0; i < mean.length; i++) out[i * 3 + c] = data[i * 3 + c] - mean[i];
        const soft = around({ size, data: out }, c, Math.max(1, Math.round(size * 0.015)));
        const most = 1.5 * (Array.from(soft, Math.abs).sort((a, b) => a - b)[soft.length >> 1] || 0);
        for (let i = 0; i < soft.length; i++) out[i * 3 + c] += Math.sign(soft[i]) * Math.min(0, most - Math.abs(soft[i]));
    }
    return { size, data: out };
}

/**
 * A large square with little missing and the same all over, out of a coarse picture: how strong the grain is where it is
 * well seen, and -1 elsewhere. An ear or a seam in it would come back all over what is made up from it. In its pixels.
 */
export function bestSquare(strength: Float32Array, wide: number, high: number, sizes: readonly number[]): { x: number; y: number; size: number } | null {
    const row = wide + 1, sums = new Float64Array(row * (high + 1)), seen = new Uint32Array(row * (high + 1)), known: number[] = [];
    for (let y = 0; y < high; y++) for (let x = 0; x < wide; x++) {
        const v = strength[y * wide + x], to = (y + 1) * row + x + 1;
        if (v >= 0) known.push(v);
        sums[to] = Math.max(v, 0) + sums[to - row] + sums[to - 1] - sums[to - row - 1];
        seen[to] = (v >= 0 ? 1 : 0) + seen[to - row] + seen[to - 1] - seen[to - row - 1];
    }
    const over = (list: Float64Array | Uint32Array, x: number, y: number, size: number) => list[(y + size) * row + x + size] - list[y * row + x + size] - list[(y + size) * row + x] + list[y * row + x];
    const usual = known.sort((a, b) => a - b)[Math.floor(known.length / 2)] || 1e-6;
    let best: { x: number; y: number; size: number } | null = null, least = Infinity;
    for (const size of sizes) {
        const block = Math.max(2, Math.floor(size / 4)), step = Math.max(1, Math.floor(size / 12));
        for (let y = 0; y + size <= high; y += step) for (let x = 0; x + size <= wide; x += step) {
            if (over(seen, x, y, size) < size * size * 0.94) continue;
            let worst = 0;
            for (let v = 0; v + block <= size; v += block) for (let u = 0; u + block <= size; u += block) worst = Math.max(worst, over(sums, x + u, y + v, block) / (block * block));
            // Neither with something in it, nor blank.
            const odd = worst / usual + (usual * size * size) / (over(sums, x, y, size) + 1e-9);
            if (odd < least) { least = odd; best = { x, y, size }; }
        }
        // Smaller ones would repeat more.
        if (best && least < 3.5) break;
    }
    return best;
}
