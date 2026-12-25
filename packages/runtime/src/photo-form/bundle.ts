import type { Lens } from "./lens";
import type { Triple } from "../stage3d/photo-view";

/** A place and where the photos have it; `within` is how far off in pixels such a spot may be. */
export interface Spot { at: [number, number, number]; pixels: ([number, number] | null)[]; within: number }

export interface Bundled {
    lenses: Lens[];
    /** In pixels, over the matched spots: half are nearer than this, before and after. */
    before: number;
    after: number;
    /** Spots each photo has. */
    counts: number[];
    /** Degrees each photo was turned. */
    turned: number[];
}

const cross = (a: readonly number[], b: readonly number[]) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** Turned by the vector `r`, in the camera's own axes. */
function turned(lens: Lens, r: readonly number[]): Lens {
    const angle = Math.hypot(...r);
    if (angle < 1e-14) return lens;
    const axes = [lens.right, lens.up, lens.forward.map((v) => -v)], k = [0, 1, 2].map((c) => (r[0] * axes[0][c] + r[1] * axes[1][c] + r[2] * axes[2][c]) / angle);
    const by = (v: readonly number[]) => { const x = cross(k, v), d = dot(k, v) * (1 - Math.cos(angle)); return [0, 1, 2].map((c) => v[c] * Math.cos(angle) + x[c] * Math.sin(angle) + k[c] * d); };
    const f = by(lens.forward), l = Math.hypot(...f), forward = f.map((v) => v / l), side = cross(forward, by(lens.up)), m = Math.hypot(...side), right = side.map((v) => v / m);
    return { ...lens, forward: forward as unknown as Triple, right: right as unknown as Triple, up: cross(right, forward) as unknown as Triple };
}

/**
 * Cameras and spots moved together until every photo sees each spot where it was found. Photos alone tell neither where a thing
 * stands nor how large it is: the spots as given do.
 */
export function bundle(given: readonly Lens[], spots: readonly Spot[], { shared, loose = 1 }: { shared: boolean; loose?: number }): Bundled {
    const n = given.length, size = n * 6 + (shared ? 1 : n), focalAt = (v: number) => n * 6 + (shared ? 0 : v);
    let lenses = [...given], at = spots.map((s) => [...s.at] as [number, number, number]);
    const middle = [0, 1, 2].map((c) => at.reduce((s, p) => s + p[c], 0) / at.length), far = given.map((l) => Math.hypot(...middle.map((m, c) => m - l.eye[c])));
    const move = new Float64Array(size), total = new Float64Array(size);
    const sigma = (i: number) => (i >= n * 6 ? 0.03 : i % 6 < 3 ? 0.02 * loose : 0.02 * loose * far[Math.floor(i / 6)]);
    const off = (l: Lens, p: readonly number[], q: readonly number[]) => { const d = [0, 1, 2].map((c) => p[c] - l.eye[c]), w = dot(d, l.forward); return w > 0 ? [l.cx + (l.focal * dot(d, l.right)) / w - q[0], l.cy - (l.focal * dot(d, l.up)) / w - q[1]] : [1e4, 1e4]; };
    /** Far off counts less: a wrong match must not pull. */
    const price = (e: number) => Math.log1p(e * e);
    const cost = (ls: readonly Lens[], ps: readonly (readonly number[])[], t: Float64Array) => {
        let sum = 0;
        spots.forEach((s, i) => s.pixels.forEach((q, v) => { if (q) sum += price(Math.hypot(...off(ls[v], ps[i], q)) / s.within); }));
        for (let i = 0; i < size; i++) sum += (t[i] / sigma(i)) ** 2;
        return sum;
    };
    const middling = (ls: readonly Lens[], ps: readonly (readonly number[])[]) => { const all: number[] = []; spots.forEach((s, i) => { if (s.within < 1) s.pixels.forEach((q, v) => { if (q) all.push(Math.hypot(...off(ls[v], ps[i], q))); }); }); return all.sort((a, b) => a - b)[Math.floor(all.length / 2)] ?? 0; };
    // The spots first: they were read off a surface that is not right yet.
    at = at.map((p, i) => placed(lenses, spots[i], p));
    const before = middling(lenses, at);
    let least = cost(lenses, at, total), damp = 1e-3;
    for (let round = 0; round < 40; round++) {
        const A = new Float64Array(size * size), g = new Float64Array(size), blocks: { V: number[]; b: number[]; W: { v: number; j: Float64Array }[] }[] = [];
        spots.forEach((s, i) => {
            const V = [0, 0, 0, 0, 0, 0, 0, 0, 0], b = [0, 0, 0], W: { v: number; j: Float64Array }[] = [];
            s.pixels.forEach((q, v) => {
                if (!q) return;
                const l = lenses[v], d = [0, 1, 2].map((c) => at[i][c] - l.eye[c]), x = dot(d, l.right), y = dot(d, l.up), w = dot(d, l.forward), e = off(l, at[i], q), long = Math.hypot(...e) / s.within, share = 1 / (s.within * s.within * (1 + long * long));
                if (!(w > 0)) return;
                const wide = new Float64Array(7 * 3);
                for (let r = 0; r < 2; r++) {
                    // By the camera's own right, up and back: how the pixel goes with a move of the place there.
                    const k = l.focal / w, own = r === 0 ? [k, 0, (k * x) / w] : [0, -k, (-k * y) / w];
                    const world = [0, 1, 2].map((c) => own[0] * l.right[c] + own[1] * l.up[c] - own[2] * l.forward[c]);
                    // Turning the camera by r moves the place by -r × p in its axes; p = (x, y, -w).
                    const p = [x, y, -w], turn = [own[1] * p[2] * 1 - own[2] * p[1], own[2] * p[0] - own[0] * p[2], own[0] * p[1] - own[1] * p[0]];
                    const j = [...turn, -world[0], -world[1], -world[2], r === 0 ? (l.focal * x) / w : (-l.focal * y) / w];
                    const to = (k2: number) => (k2 < 6 ? v * 6 + k2 : focalAt(v));
                    for (let a = 0; a < 7; a++) { g[to(a)] += share * j[a] * e[r]; for (let c = 0; c < 7; c++) A[to(a) * size + to(c)] += share * j[a] * j[c]; for (let c = 0; c < 3; c++) wide[a * 3 + c] += share * j[a] * world[c]; }
                    for (let a = 0; a < 3; a++) { b[a] += share * world[a] * e[r]; for (let c = 0; c < 3; c++) V[a * 3 + c] += share * world[a] * world[c]; }
                }
                W.push({ v, j: wide });
            });
            blocks.push({ V, b, W });
        });
        for (let i = 0; i < size; i++) { const s = 1 / sigma(i) ** 2; A[i * size + i] += s; g[i] += s * total[i]; }
        let better = false;
        for (let attempt = 0; attempt < 8 && !better; attempt++) {
            const S = A.slice(), r = g.slice(), inverse: number[][] = [];
            for (let i = 0; i < size; i++) S[i * size + i] *= 1 + damp;
            blocks.forEach(({ V, b, W }) => {
                const inv = inverse3(V.map((q, k) => (k % 4 === 0 ? q * (1 + damp) + 1e-9 : q)));
                inverse.push(inv);
                const to = (v: number, a: number) => (a < 6 ? v * 6 + a : focalAt(v));
                for (const p of W) for (let a = 0; a < 7; a++) {
                    const h = [0, 1, 2].map((c) => p.j[a * 3] * inv[c] + p.j[a * 3 + 1] * inv[3 + c] + p.j[a * 3 + 2] * inv[6 + c]);
                    r[to(p.v, a)] -= dot(h, b);
                    for (const q of W) for (let c = 0; c < 7; c++) S[to(p.v, a) * size + to(q.v, c)] -= h[0] * q.j[c * 3] + h[1] * q.j[c * 3 + 1] + h[2] * q.j[c * 3 + 2];
                }
            });
            const x = solved(S, r, size);
            if (!x) { damp *= 8; continue; }
            for (let i = 0; i < size; i++) move[i] = -x[i];
            const next = lenses.map((l, v) => ({ ...turned(l, [move[v * 6], move[v * 6 + 1], move[v * 6 + 2]]), eye: [0, 1, 2].map((c) => l.eye[c] + move[v * 6 + 3 + c]) as unknown as Triple, focal: l.focal * Math.exp(move[focalAt(v)]) }));
            const moved = at.map((p, i) => {
                const { b, W } = blocks[i], t = [...b];
                for (const { v, j } of W) for (let a = 0; a < 7; a++) { const m = move[a < 6 ? v * 6 + a : focalAt(v)]; for (let c = 0; c < 3; c++) t[c] += j[a * 3 + c] * m; }
                const inv = inverse[i];
                return [0, 1, 2].map((c) => p[c] - (inv[c * 3] * t[0] + inv[c * 3 + 1] * t[1] + inv[c * 3 + 2] * t[2])) as [number, number, number];
            });
            const sum = total.map((t, i) => t + move[i]), now = cost(next, moved, sum);
            if (now < least) {
                better = true;
                const gain = least - now;
                lenses = next; at = moved; total.set(sum); least = now; damp = Math.max(damp / 5, 1e-9);
                if (gain < 1e-6 * now) round = 40;
            } else damp *= 6;
        }
        if (!better) break;
    }
    const after = middling(lenses, at);
    lenses = settled(lenses, at, spots);
    return { lenses, before, after, counts: given.map((_, v) => spots.filter((s) => s.pixels[v] && s.within < 1).length), turned: lenses.map((l, v) => (Math.acos(Math.min(1, (dot(l.right, given[v].right) + dot(l.up, given[v].up) + dot(l.forward, given[v].forward) - 1) / 2)) * 180) / Math.PI) };
}

/** The cameras turned, shifted and scaled as one, so that the spots they found lie on the places given. */
function settled(lenses: readonly Lens[], at: readonly (readonly number[])[], spots: readonly Spot[]): Lens[] {
    const middle = [0, 1, 2].map((c) => at.reduce((s, p) => s + p[c], 0) / at.length);
    let axes = [[1, 0, 0], [0, 1, 0], [0, 0, 1]], size = 1, shift = [0, 0, 0];
    const to = (p: readonly number[]) => { const d = p.map((v, c) => v - middle[c]); return [0, 1, 2].map((c) => middle[c] + shift[c] + size * dot(axes[c], d)); };
    for (let round = 0; round < 20; round++) {
        const now = at.map(to), off = now.map((p, i) => p.map((v, c) => spots[i].at[c] - v)), far = off.map((o) => Math.hypot(...o)), usual = 2 * [...far].sort((a, b) => a - b)[far.length >> 1] + 1e-9;
        const A = new Float64Array(49), b = new Float64Array(7);
        now.forEach((p, i) => {
            const share = 1 / (1 + (far[i] / usual) ** 2) ** 2, d = p.map((v, c) => v - middle[c] - shift[c]);
            for (let r = 0; r < 3; r++) {
                const e = [0, 1, 2].map((c) => (c === r ? 1 : 0)), j = [...cross(d, e), ...e, d[r]];
                for (let a = 0; a < 7; a++) { b[a] += share * j[a] * off[i][r]; for (let c = 0; c < 7; c++) A[a * 7 + c] += share * j[a] * j[c]; }
            }
        });
        for (let i = 0; i < 7; i++) A[i * 8] += 1e-9;
        const x = solved(A, b, 7);
        if (!x) break;
        const w = [...x.subarray(0, 3)], angle = Math.hypot(...w), k = w.map((v) => v / (angle || 1));
        // The rows of the turn, each column of it turned further.
        const columns = [0, 1, 2].map((c) => { const v = axes.map((row) => row[c]), s = cross(k, v), h = dot(k, v) * (1 - Math.cos(angle)); return v.map((q, i) => q * Math.cos(angle) + s[i] * Math.sin(angle) + k[i] * h); });
        axes = [0, 1, 2].map((r) => columns.map((column) => column[r]));
        size *= 1 + x[6];
        shift = shift.map((v, c) => v + x[3 + c]);
    }
    const way = (v: readonly number[]) => axes.map((row) => dot(row, v)) as unknown as Triple;
    return lenses.map((l) => ({ ...l, eye: to(l.eye) as unknown as Triple, right: way(l.right), up: way(l.up), forward: way(l.forward) }));
}

/** The place nearest to all its rays. */
function placed(lenses: readonly Lens[], { pixels }: Spot, from: [number, number, number]): [number, number, number] {
    const V = [0, 0, 0, 0, 0, 0, 0, 0, 0], b = [0, 0, 0];
    let count = 0;
    pixels.forEach((q, v) => {
        if (!q) return;
        count++;
        const l = lenses[v], a = (q[0] - l.cx) / l.focal, c = (l.cy - q[1]) / l.focal, d = [0, 1, 2].map((k) => l.forward[k] + l.right[k] * a + l.up[k] * c), long = Math.hypot(...d);
        for (let r = 0; r < 3; r++) for (let k = 0; k < 3; k++) { const m = (r === k ? 1 : 0) - (d[r] * d[k]) / long ** 2; V[r * 3 + k] += m; b[r] += m * l.eye[k]; }
    });
    if (count < 2) return from;
    const inv = inverse3(V);
    return [0, 1, 2].map((r) => dot(inv.slice(r * 3, r * 3 + 3), b)) as [number, number, number];
}

function inverse3(m: readonly number[]): number[] {
    const [a, b, c, d, e, f, g, h, i] = m, det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g) || 1e-30;
    return [e * i - f * h, c * h - b * i, b * f - c * e, f * g - d * i, a * i - c * g, c * d - a * f, d * h - e * g, b * g - a * h, a * e - b * d].map((v) => v / det);
}

/** By Cholesky. */
function solved(A: Float64Array, b: Float64Array, n: number): Float64Array | null {
    const L = A.slice(), x = b.slice();
    for (let i = 0; i < n; i++) for (let j = 0; j <= i; j++) {
        let s = L[i * n + j];
        for (let k = 0; k < j; k++) s -= L[i * n + k] * L[j * n + k];
        if (i === j) { if (!(s > 0)) return null; L[i * n + i] = Math.sqrt(s); } else L[i * n + j] = s / L[j * n + j];
    }
    for (let i = 0; i < n; i++) { for (let k = 0; k < i; k++) x[i] -= L[i * n + k] * x[k]; x[i] /= L[i * n + i]; }
    for (let i = n - 1; i >= 0; i--) { for (let k = i + 1; k < n; k++) x[i] -= L[k * n + i] * x[k]; x[i] /= L[i * n + i]; }
    return x;
}
