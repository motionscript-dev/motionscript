import type { Mesh } from "./mesh";

/** Ten numbers a vertex: how far a place is from the planes that meet there, squared and summed. */
const TEN = 10;
/** What an edge's own length costs beside how far the surface moves, so that flat places keep even triangles. */
const EVEN = 2e-4;
/** How much of the cheapest edges goes at once, before their costs are worked out again. */
const SHARE = 0.3;

/** The surface with about as many triangles as `wanted`, fewer where it is flat (quadric error metrics, Garland and Heckbert 1997), and more where `heed`, one number a vertex, is higher. A closed one stays closed. */
export function simplified(mesh: Mesh, wanted: number, heed?: Float64Array): Mesh {
    const at = mesh.at.slice(), n = at.length / 3, q = new Float64Array(n * TEN), touched = new Uint8Array(n), into = new Uint32Array(n), beside = new Int32Array(n).fill(-1);
    let index = mesh.index.slice();
    for (let t = 0; t < index.length; t += 3) {
        const [x, y, z] = facing(at, index[t], index[t + 1], index[t + 2]), l = Math.hypot(x, y, z);
        if (l === 0) continue;
        const a = x / l, b = y / l, c = z / l, p = index[t] * 3, d = -(a * at[p] + b * at[p + 1] + c * at[p + 2]), w = (l / 6) * (heed ? (heed[index[t]] + heed[index[t + 1]] + heed[index[t + 2]]) / 3 : 1), ten = [a * a, a * b, a * c, a * d, b * b, b * c, b * d, c * c, c * d, d * d];
        for (let k = 0; k < 3; k++) for (let i = 0; i < TEN; i++) q[index[t + k] * TEN + i] += w * ten[i];
    }
    const best = new Float64Array(3);
    while (index.length / 3 > wanted) {
        const triangles = index.length / 3, start = new Uint32Array(n + 1);
        for (const v of index) start[v + 1]++;
        for (let v = 0; v < n; v++) start[v + 1] += start[v];
        const next = start.slice(0, n), around = new Uint32Array(index.length);
        for (let i = 0; i < index.length; i++) around[next[index[i]]++] = Math.floor(i / 3);

        const from: number[] = [], to: number[] = [], cost: number[] = [];
        for (let i = 0; i < index.length; i++) {
            const a = index[i], b = index[i % 3 === 2 ? i - 2 : i + 1];
            if (a < b) { from.push(a); to.push(b); cost.push(costOf(at, q, a, b, best)); }
        }
        const sample = Float64Array.from({ length: Math.min(cost.length, 20_000) }, (_, i) => cost[Math.floor((i * cost.length) / Math.min(cost.length, 20_000))]).sort();
        const most = sample[Math.floor(sample.length * SHARE)] ?? Infinity, order = Uint32Array.from(cost.keys()).filter((e) => cost[e] <= most).sort((a, b) => cost[a] - cost[b]);
        touched.fill(0);
        for (let v = 0; v < n; v++) into[v] = v;
        let left = triangles;
        for (const e of order) {
            if (left <= wanted) break;
            const a = from[e], b = to[e];
            if (touched[a] || touched[b]) continue;
            // Two neighbours in common and no more, or the surface would come to touch itself.
            let common = 0;
            for (let k = start[a]; k < start[a + 1]; k++) for (let c = 0; c < 3; c++) beside[index[around[k] * 3 + c]] = a;
            for (let k = start[b]; k < start[b + 1]; k++) for (let c = 0; c < 3; c++) { const v = index[around[k] * 3 + c]; if (v !== a && v !== b && beside[v] === a) { common++; beside[v] = -1; } }
            for (let k = start[a]; k < start[a + 1]; k++) for (let c = 0; c < 3; c++) beside[index[around[k] * 3 + c]] = -1;
            if (common !== 2) continue;
            costOf(at, q, a, b, best);
            if (turnsOver(at, index, around, start, a, b, best) || turnsOver(at, index, around, start, b, a, best)) continue;
            for (const v of [a, b]) for (let k = start[v]; k < start[v + 1]; k++) for (let c = 0; c < 3; c++) touched[index[around[k] * 3 + c]] = 1;
            for (let c = 0; c < 3; c++) at[a * 3 + c] = best[c];
            for (let i = 0; i < TEN; i++) q[a * TEN + i] += q[b * TEN + i];
            into[b] = a;
            left -= 2;
        }
        if (left === triangles) break;
        let end = 0;
        for (let t = 0; t < index.length; t += 3) {
            const a = into[index[t]], b = into[index[t + 1]], c = into[index[t + 2]];
            if (a !== b && b !== c && c !== a) { index[end++] = a; index[end++] = b; index[end++] = c; }
        }
        index = index.slice(0, end);
    }
    const place = new Int32Array(n).fill(-1), out: number[] = [];
    for (let i = 0; i < index.length; i++) {
        const v = index[i];
        if (place[v] < 0) { place[v] = out.length / 3; out.push(at[v * 3], at[v * 3 + 1], at[v * 3 + 2]); }
        index[i] = place[v];
    }
    return { at: Float64Array.from(out), index };
}

function facing(at: Float64Array, a: number, b: number, c: number): [number, number, number] {
    const ux = at[b * 3] - at[a * 3], uy = at[b * 3 + 1] - at[a * 3 + 1], uz = at[b * 3 + 2] - at[a * 3 + 2], vx = at[c * 3] - at[a * 3], vy = at[c * 3 + 1] - at[a * 3 + 1], vz = at[c * 3 + 2] - at[a * 3 + 2];
    return [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
}

/** What it costs to make one of `a` and `b`, and in `best` where that goes. */
function costOf(at: Float64Array, q: Float64Array, a: number, b: number, best: Float64Array): number {
    const i = a * TEN, j = b * TEN, xx = q[i] + q[j], xy = q[i + 1] + q[j + 1], xz = q[i + 2] + q[j + 2], xw = q[i + 3] + q[j + 3], yy = q[i + 4] + q[j + 4], yz = q[i + 5] + q[j + 5], yw = q[i + 6] + q[j + 6], zz = q[i + 7] + q[j + 7], zw = q[i + 8] + q[j + 8], ww = q[i + 9] + q[j + 9];
    const off = (x: number, y: number, z: number) => x * x * xx + y * y * yy + z * z * zz + 2 * (x * y * xy + x * z * xz + y * z * yz + x * xw + y * yw + z * zw) + ww;
    const p = a * 3, r = b * 3, mx = (at[p] + at[r]) / 2, my = (at[p + 1] + at[r + 1]) / 2, mz = (at[p + 2] + at[r + 2]) / 2, long = (at[p] - at[r]) ** 2 + (at[p + 1] - at[r + 1]) ** 2 + (at[p + 2] - at[r + 2]) ** 2;
    const c0 = yy * zz - yz * yz, c1 = xz * yz - xy * zz, c2 = xy * yz - xz * yy, det = xx * c0 + xy * c1 + xz * c2, trace = xx + yy + zz;
    let x = mx, y = my, z = mz, least = off(mx, my, mz);
    if (det > 1e-6 * trace ** 3) {
        const u = -(c0 * xw + c1 * yw + c2 * zw) / det, v = -(c1 * xw + (xx * zz - xz * xz) * yw + (xy * xz - xx * yz) * zw) / det, w = -(c2 * xw + (xy * xz - xx * yz) * yw + (xx * yy - xy * xy) * zw) / det;
        if ((u - mx) ** 2 + (v - my) ** 2 + (w - mz) ** 2 < long) { x = u; y = v; z = w; least = off(u, v, w); }
    }
    best[0] = x; best[1] = y; best[2] = z;
    return Math.max(0, least) + EVEN * trace * long;
}

/** Whether a triangle of `v` that `other` is not in would face another way with `v` at `to`. */
function turnsOver(at: Float64Array, index: Uint32Array, around: Uint32Array, start: Uint32Array, v: number, other: number, to: Float64Array): boolean {
    for (let k = start[v]; k < start[v + 1]; k++) {
        const t = around[k] * 3, a = index[t], b = index[t + 1], c = index[t + 2];
        if (a === other || b === other || c === other) continue;
        const before = facing(at, a, b, c), kept = [at[v * 3], at[v * 3 + 1], at[v * 3 + 2]];
        for (let i = 0; i < 3; i++) at[v * 3 + i] = to[i];
        const after = facing(at, a, b, c);
        for (let i = 0; i < 3; i++) at[v * 3 + i] = kept[i];
        if (before[0] * after[0] + before[1] * after[1] + before[2] * after[2] < 0.3 * Math.hypot(...before) * Math.hypot(...after)) return true;
    }
    return false;
}
