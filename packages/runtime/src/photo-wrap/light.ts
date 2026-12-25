import { eachPixel } from "./raster";
import type { WrapSurface } from "./surface";

/** How bright a photo shows a vertex, linear, and how surely. */
export interface LightSample {
    vertex: number;
    /** Samples with the same number were lit alike. */
    under: number;
    kind: number;
    bright: number;
    weight: number;
}

export interface FoundLight {
    /** By light: how much of it falls on each vertex; 1 is what the well lit of the surface has. */
    falls: Float32Array[];
    /** How uneven the light is, as a share of its middle, and how much of the unevenness of the photos it explains, 0 to 1. */
    uneven: number;
    explained: number;
    /** How far what it says is from the photos: the middle of the differences, as a share. */
    error: number;
}

/** Of what is seen, from the brightest: the share that is lit as a photo is exposed for. */
const WELL = [0.2, 0.4] as const;
type Direction = readonly [number, number, number];

/** Spread over a ball: the corners of a twenty-sided one whose sides are cut in `parts`. */
function around(parts: number): Direction[] {
    const g = (1 + Math.sqrt(5)) / 2, corners: number[][] = [];
    for (const a of [-1, 1]) for (const b of [-g, g]) corners.push([0, a, b], [a, b, 0], [b, 0, a]);
    const out = new Map<string, Direction>(), near = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < 2.01;
    for (let i = 0; i < 12; i++) for (let j = i + 1; j < 12; j++) for (let k = j + 1; k < 12; k++) {
        const [a, b, c] = [corners[i], corners[j], corners[k]];
        if (!near(a, b) || !near(b, c) || !near(a, c)) continue;
        for (let u = 0; u <= parts; u++) for (let v = 0; v <= parts - u; v++) {
            const p = [0, 1, 2].map((q) => (a[q] * u + b[q] * v + c[q] * (parts - u - v)) / parts), l = Math.hypot(...p);
            const d = p.map((q) => q / l) as unknown as Direction;
            out.set(d.map((q) => q.toFixed(4)).join(), d);
        }
    }
    return [...out.values()];
}

/** The model without its small detail, so that what stands in whose light is quickly drawn. */
function coarse({ at, index, min, size }: WrapSurface): { at: Float32Array; index: Uint32Array } {
    const cell = size / 110, places = new Map<number, number>(), sums: number[] = [], to = new Uint32Array(at.length / 3);
    for (let v = 0; v < to.length; v++) {
        const key = [0, 1, 2].reduce((sum, k) => sum * 256 + Math.floor((at[v * 3 + k] - min[k]) / cell), 0);
        let place = places.get(key);
        if (place === undefined) { places.set(key, (place = sums.length / 4)); sums.push(0, 0, 0, 0); }
        for (let k = 0; k < 3; k++) sums[place * 4 + k] += at[v * 3 + k];
        sums[place * 4 + 3]++;
        to[v] = place;
    }
    const out = new Float32Array((sums.length / 4) * 3), kept: number[] = [];
    for (let p = 0; p < sums.length / 4; p++) for (let k = 0; k < 3; k++) out[p * 3 + k] = sums[p * 4 + k] / sums[p * 4 + 3];
    const known = new Set<string>();
    for (let t = 0; t < index.length; t += 3) {
        const [a, b, c] = [to[index[t]], to[index[t + 1]], to[index[t + 2]]];
        if (a === b || b === c || a === c) continue;
        const key = [a, b, c].sort((x, y) => x - y).join();
        if (!known.has(key)) { known.add(key); kept.push(a, b, c); }
    }
    return { at: out, index: Uint32Array.from(kept) };
}

/** The model as a lamp in a direction sees it, `away` from the middle in sizes of the model: who is in its light, and in how much. */
class Shade {
    private readonly depth: Float32Array;
    private readonly right: Direction;
    private readonly up: Direction;
    private readonly scale: number;
    private readonly off: number;
    private readonly middle: Direction;
    constructor(mesh: { at: Float32Array; index: Uint32Array }, { min, max, size }: WrapSurface, readonly way: Direction, readonly away = Infinity, private readonly wide = 220) {
        const side: Direction = Math.abs(way[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0], r = cross(side, way), l = Math.hypot(...r);
        this.right = [r[0] / l, r[1] / l, r[2] / l];
        this.up = cross(way, this.right);
        this.off = away * size;
        // From near, its near side takes up more room.
        this.scale = (wide * 0.98) / size * (away === Infinity ? 1 : 1 - 0.5 / away);
        this.middle = [0, 1, 2].map((k) => (min[k] + max[k]) / 2) as unknown as Direction;
        this.depth = new Float32Array(wide * wide).fill(Infinity);
        const p = (v: number) => this.of(mesh.at[v * 3], mesh.at[v * 3 + 1], mesh.at[v * 3 + 2]);
        for (let t = 0; t < mesh.index.length; t += 3) {
            const a = p(mesh.index[t]), b = p(mesh.index[t + 1]), c = p(mesh.index[t + 2]);
            eachPixel(a[0], a[1], b[0], b[1], c[0], c[1], 0, 0, wide, wide, (x, y, wb, wc) => {
                const d = a[2] + (b[2] - a[2]) * wb + (c[2] - a[2]) * wc, i = y * wide + x;
                if (d < this.depth[i]) this.depth[i] = d;
            });
        }
    }
    private of(x: number, y: number, z: number): [number, number, number] {
        const p: Direction = [x - this.middle[0], y - this.middle[1], z - this.middle[2]], toward = dot(p, this.way), by = this.scale * (this.off === Infinity ? 1 : this.off / (this.off - toward));
        return [dot(p, this.right) * by + this.wide / 2, dot(p, this.up) * by + this.wide / 2, -toward * this.scale];
    }
    /** How much falls on a surface that faces `n`: 1 where it faces a lamp as far as the middle is. */
    falls(p: Direction, n: Direction): number {
        let c = dot(n, this.way);
        if (this.off !== Infinity) {
            const to = [0, 1, 2].map((k) => this.middle[k] + this.way[k] * this.off - p[k]) as unknown as Direction, l = Math.hypot(...to);
            c = (dot(n, to) / l) * (this.off / l) ** 2;
        }
        return c <= 0 ? 0 : c * this.light(p[0], p[1], p[2], n);
    }
    /** 0 to 1, over four pixels. A place is lifted off the surface, or it would stand in its own. */
    light(x: number, y: number, z: number, n: Direction): number {
        const lift = 2.2 / this.scale, [px, py, d] = this.of(x + n[0] * lift, y + n[1] * lift, z + n[2] * lift);
        const i = Math.min(this.wide - 2, Math.max(0, Math.floor(px - 0.5))), j = Math.min(this.wide - 2, Math.max(0, Math.floor(py - 0.5))), at = j * this.wide + i;
        const a = Math.min(1, Math.max(0, px - 0.5 - i)), b = Math.min(1, Math.max(0, py - 0.5 - j)), free = (k: number) => (this.depth[k] > d - 1.2 ? 1 : 0);
        return (free(at) * (1 - a) + free(at + 1) * a) * (1 - b) + (free(at + this.wide) * (1 - a) + free(at + this.wide + 1) * a) * b;
    }
}

/** One light, as it falls in each photo. */
interface Lamp { way: Direction; away: number; by: Shade[] }
/** Of a camera: its right, its up, and the way back from it. */
export type Axes = readonly [Direction, Direction, Direction];
const from = (axes: Axes, d: Direction) => [0, 1, 2].map((k) => axes[0][k] * d[0] + axes[1][k] * d[1] + axes[2][k] * d[2]) as unknown as Direction;

const dot = (a: Direction, b: Direction) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Direction, b: Direction): Direction => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/**
 * The light the photos were taken in, out of how bright the surface is by the way it faces and what stands before it:
 * so much from each of many directions, none below 0, and one brightness for each kind of surface, that agree best with
 * what is seen. Its colour is not looked for: a blue shade and a blue thing look the same. The surface's own pattern is no part of it as long as it does not go with its form.
 * With `turns`, the cameras' axes by `under`, the lights are the same lamps in all of the photos, fixed to the camera, as where a thing is turned before it; they may be near, and each photo has a brightness of its own.
 */
export function findLight(surface: WrapSurface, normal: Float32Array, samples: readonly LightSample[], kinds: number, turns?: readonly Axes[]): FoundLight | null {
    if (samples.length < 200) return null;
    const mesh = coarse(surface), unders = turns?.length ?? Math.max(...samples.map((s) => s.under)) + 1;
    const place = (v: number): [Direction, Direction] => [[surface.at[v * 3], surface.at[v * 3 + 1], surface.at[v * 3 + 2]], [normal[v * 3], normal[v * 3 + 1], normal[v * 3 + 2]]];
    const falls = (shade: Shade, v: number) => { const [p, n] = place(v); return shade.falls(p, n); };
    // Lights that stay with the camera come from elsewhere in every photo.
    const sets = turns ? 1 : unders;
    const lamp = (way: Direction, away?: number): Lamp => ({ way, away: away ?? Infinity, by: (turns ?? [null]).map((turn) => new Shade(mesh, surface, turn ? from(turn, way) : way, away)) });
    const under = ({ by }: Lamp, u: number) => by[turns ? u : 0], column = (one: Lamp) => Float32Array.from(samples, (s) => falls(under(one, s.under), s.vertex));

    let shades = around(3).map((way) => lamp(way));
    let table = shades.map(column);
    const exposed = new Float64Array(unders).fill(1);
    const own = new Float64Array(kinds).fill(1), trust = Float64Array.from(samples, (s) => s.weight), seen = samples.map((s) => Math.max(s.bright, 0.004)), said = new Float64Array(samples.length);
    let amounts: Float64Array[] = [];

    const fit = (rounds: number) => {
        const m = shades.length, row = new Float64Array(m);
        for (let round = 0; round < rounds; round++) {
            amounts = Array.from({ length: sets }, (_, u) => {
                const A = new Float64Array(m * m), b = new Float64Array(m);
                samples.forEach((s, i) => {
                    if (!turns && s.under !== u) return;
                    // Differences count as shares of the brightness: a dark spot says as much as a light one.
                    for (let k = 0; k < m; k++) row[k] = (table[k][i] * own[s.kind] * exposed[s.under]) / seen[i];
                    for (let k = 0; k < m; k++) {
                        if (row[k] === 0) continue;
                        const w = trust[i] * row[k];
                        b[k] += w;
                        for (let l = k; l < m; l++) A[k * m + l] += w * row[l];
                    }
                });
                let mean = 0;
                for (let k = 0; k < m; k++) mean += A[k * m + k] / m;
                for (let k = 0; k < m; k++) { A[k * m + k] += mean * 0.004 + 1e-12; for (let l = 0; l < k; l++) A[k * m + l] = A[l * m + k]; }
                return nonNegative(A, b, m);
            });
            const ratios: number[][] = Array.from({ length: kinds }, () => []);
            samples.forEach((s, i) => {
                said[i] = Math.max(1e-4, exposed[s.under] * amounts[turns ? 0 : s.under].reduce((sum, a, k) => sum + a * table[k][i], 0));
                ratios[s.kind].push(s.bright / said[i]);
                trust[i] = s.weight / (1 + (Math.log(seen[i] / Math.max(said[i] * own[s.kind], 0.004)) / 0.45) ** 2);
            });
            // Only the kinds against each other: one factor over all of them is the light's.
            const enough = ratios.map((of) => of.length > 20);
            let log = 0, n = 0;
            ratios.forEach((of, k) => { if (enough[k]) { own[k] = middleOf(of); log += Math.log(own[k]) * of.length; n += of.length; } });
            for (let k = 0; k < kinds; k++) if (enough[k]) own[k] /= Math.exp(log / n);
            if (turns) for (let u = 0; u < unders; u++) {
                const off = samples.flatMap((s, i) => (s.under === u ? [s.bright / (said[i] * own[s.kind])] : []));
                if (off.length > 20) exposed[u] *= middleOf(off);
            }
        }
    };
    fit(4);
    // The strongest are looked for again beside where they were found: a sun is smaller than the spaces between.
    for (const apart of [0.2, 0.1]) {
        const strength = shades.map((_, k) => amounts.reduce((sum, of) => sum + of[k], 0)), total = strength.reduce((a, b) => a + b, 0);
        const strong = [...strength.keys()].sort((a, b) => strength[b] - strength[a]).slice(0, 3).filter((k) => strength[k] > total * 0.06);
        const kept = [...strength.keys()].filter((k) => strength[k] > total * 0.002);
        const more = strong.flatMap((k) => {
            const { way, away } = shades[k], r = cross(Math.abs(way[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0], way), l = Math.hypot(...r), x: Direction = [r[0] / l, r[1] / l, r[2] / l], y = cross(way, x);
            const beside = Array.from({ length: 6 }, (_, i): Direction => {
                const a = (i * Math.PI) / 3, d = [0, 1, 2].map((q) => way[q] + (x[q] * Math.cos(a) + y[q] * Math.sin(a)) * apart), s = Math.hypot(...d);
                return [d[0] / s, d[1] / s, d[2] / s];
            });
            // Only lamps stand near. Of a light that stays where the thing is, near could be as well a thing that is paler on that side.
            const nearer = !turns ? [] : away === Infinity ? [3, 1.7, 1] : [away * 1.3, Math.max(0.75, away / 1.3)];
            return [...beside.map((to) => lamp(to, away)), ...nearer.map((to) => lamp(way, to))];
        });
        table = [...kept.map((k) => table[k]), ...more.map(column)];
        shades = [...kept.map((k) => shades[k]), ...more];
        fit(2);
    }

    const count = surface.at.length / 3, out = Array.from({ length: unders }, () => new Float32Array(count));
    shades.forEach((shade, k) => {
        if (amounts.every((of) => of[k] === 0)) return;
        for (let v = 0; v < count; v++) {
            if (turns) out.forEach((of, u) => { of[v] += amounts[0][k] * exposed[u] * falls(shade.by[u], v); });
            else { const f = falls(shade.by[0], v); if (f > 0) amounts.forEach((of, u) => { out[u][v] += of[k] * f; }); }
        }
    });
    out.forEach((of, u) => {
        const mine = [...said].filter((_, i) => turns || samples[i].under === u).sort((a, b) => b - a), well = mine.slice(Math.floor(mine.length * WELL[0]), Math.floor(mine.length * WELL[1]) + 1);
        const one = well.reduce((a, b) => a + b, 0) / well.length || 1;
        for (let v = 0; v < count; v++) of[v] /= one;
    });
    const logs = samples.map((s, i) => Math.log(seen[i] / Math.max(own[s.kind], 1e-3))), model = [...said].map(Math.log);
    // By trust: a tree before a wall is no light on it.
    const all = trust.reduce((a, b) => a + b, 0), mean = (values: number[]) => values.reduce((sum, v, i) => sum + v * trust[i], 0) / all;
    const spread = (values: number[]) => { const m = mean(values); return mean(values.map((v) => (v - m) ** 2)); };
    return {
        falls: out, uneven: Math.sqrt(spread(model)), explained: Math.max(0, 1 - spread(logs.map((v, i) => v - model[i])) / Math.max(spread(logs), 1e-9)),
        error: middleOf(logs.map((v, i) => Math.abs(v - model[i]))),
    };
}

/** The middle one, or where half of the `weight` is below it. */
export function middleOf(values: readonly number[], weight?: readonly number[]): number {
    if (!weight) {
        const sorted = [...values].sort((a, b) => a - b);
        return sorted[Math.floor(sorted.length / 2)] ?? 0;
    }
    const order = [...values.keys()].sort((a, b) => values[a] - values[b]);
    let left = weight.reduce((a, b) => a + b, 0) / 2;
    return values[order.find((i) => (left -= weight[i]) <= 0) ?? -1] ?? 0;
}

/** The least squares of `A x = b` with no x below 0, one number after the other. */
function nonNegative(A: Float64Array, b: Float64Array, n: number): Float64Array {
    const x = new Float64Array(n), left = Float64Array.from(b, (v) => -v);
    for (let round = 0; round < 400; round++) {
        let most = 0;
        for (let k = 0; k < n; k++) {
            const to = Math.max(0, x[k] - left[k] / A[k * n + k]), by = to - x[k];
            if (by === 0) continue;
            x[k] = to;
            most = Math.max(most, Math.abs(by));
            for (let l = 0; l < n; l++) left[l] += by * A[k * n + l];
        }
        if (most < 1e-6) break;
    }
    return x;
}
