import type { Lens } from "./lens";
import type { Pull } from "./fit";
import type { Loops } from "./loops";
import { eased, normalsOf, spread, units, type Mesh, type Ring } from "./mesh";
import { sampled, type Plane } from "./plane";
import { seen, sightOf, type Sight } from "./raster";
import { knownAround, solved } from "./solve";

/** A photo's light, not its picture's numbers: red, green and blue, linear, at the size the camera is for. */
export interface Lit { lens: Lens; colors: readonly [Plane, Plane, Plane]; inside: Plane; hidden: Plane | null }

export interface ReliefOptions {
    /** The size of a pixel at the thing, which `most` and the stiffness count in. */
    unit: number;
    /** How far around light and dark is taken for the light's and the thing's own broad change, in steps from vertex to vertex. */
    broad: number;
    stiff: number;
    hold: number;
    /** Where depths and outlines put each vertex, which the relief may not leave as a whole: how much that counts, and from how many units off less. */
    anchor?: { pulls: readonly Pull[]; share: readonly number[]; far: number };
    /** How well depths tell each vertex' place, 0 to 1, and over how many steps they do: what is broader than that stays as it was there. */
    told?: { sure: Float64Array; steps: number };
    /** Where relief is asked for, 0 to 1 at each vertex; everywhere without it. */
    where?: Float64Array;
    /** No relief higher than about this many units. */
    most: number;
    /** What a slope costs that light and dark ask for: more keeps streaks out where one photo sees a place, and flattens the rest a little. */
    calm: number;
}

/** How strong a plain thing's own pattern is at the least, as the usual logarithm of light. */
const PLAIN = 0.03;
/** The share of a thing's pattern that is reckoned with where depths don't tell the surface: there light and dark are all there is to go by. */
const UNTOLD = 0.35;

/** From which cosine on a photo is asked about a spot, and over how much it comes to count in full. The last relief goes to the very rim; before it depths have the word there. */
const RIM = { last: [0.12, 0.15, 0.3], first: [0.2, 0.32, 0.35] };

/** How many times more a slope costs where no photo shows a place well: it stays as it was there and makes no spikes. */
const LONE = 10;

/** What light from everywhere gives a surface facing one way: nine numbers (Ramamoorthi and Hanrahan 2001). */
function bases(x: number, y: number, z: number, out: Float64Array): void {
    out[0] = 1; out[1] = x; out[2] = y; out[3] = z; out[4] = x * y; out[5] = x * z; out[6] = y * z; out[7] = x * x - y * y; out[8] = 3 * z * z - 1;
}

/** Pixels where what is seen is near something that stands before it, or near its own edge. */
function rims({ width, height, depth }: Sight, r: number, gap: number): Uint8Array {
    const near = depth.slice(), line = new Float32Array(Math.max(width, height));
    const pass = (count: number, step: number, at: number) => {
        for (let i = 0; i < count; i++) line[i] = near[at + i * step];
        for (let i = 0; i < count; i++) { let m = line[i]; for (let k = Math.max(0, i - r); k <= Math.min(count - 1, i + r); k++) if (line[k] < m) m = line[k]; near[at + i * step] = m; }
    };
    for (let y = 0; y < height; y++) pass(width, 1, y * width);
    for (let x = 0; x < width; x++) pass(height, width, x);
    const out = new Uint8Array(depth.length);
    for (let i = 0; i < out.length; i++) out[i] = depth[i] < Infinity && depth[i] - near[i] > gap ? 1 : 0;
    return out;
}

interface Seen { weight: Float64Array; cos: Float64Array; light: Float64Array; colors: [Float32Array, Float32Array, Float32Array] }

/** What each photo shows of each vertex, and the light it was taken in. */
export function lights(mesh: Mesh, normal: Float64Array, photos: readonly Lit[], unit: number, least = RIM.first[0]): Seen[] {
    const n = mesh.at.length / 3, b = new Float64Array(9);
    return photos.map(({ lens, colors, inside, hidden }) => {
        const p = seen(mesh.at, lens), sight = sightOf(mesh, lens, p), rim = rims(sight, 3, 14 * unit), weight = new Float64Array(n), cos = new Float64Array(n), rgb = colors.map(() => new Float32Array(n)) as Seen["colors"];
        for (let i = 0; i < n; i++) {
            const e = [lens.eye[0] - mesh.at[i * 3], lens.eye[1] - mesh.at[i * 3 + 1], lens.eye[2] - mesh.at[i * 3 + 2]];
            cos[i] = (e[0] * normal[i * 3] + e[1] * normal[i * 3 + 1] + e[2] * normal[i * 3 + 2]) / Math.hypot(e[0], e[1], e[2]);
            const x = Math.floor(p[i * 3]), y = Math.floor(p[i * 3 + 1]);
            if (cos[i] < least || x < 2 || y < 2 || x >= lens.width - 2 || y >= lens.height - 2) continue;
            const at = y * lens.width + x;
            if (inside.data[at] < 0.5 || (hidden && hidden.data[at] > 0) || rim[at] || p[i * 3 + 2] > sight.depth[at] + 6 * unit) continue;
            for (let c = 0; c < 3; c++) rgb[c][i] = Math.max(0.002, sampled(colors[c], p[i * 3], p[i * 3 + 1]));
            weight[i] = rgb[1][i] > 0.004 ? 1 : 0;
        }
        // Nine numbers that explain best how light it is by where it faces; what is far from that counts less.
        const light = new Float64Array(9), used: number[] = [], step = Math.max(1, Math.floor(n / 60_000));
        for (let i = 0; i < n; i += step) if (weight[i] > 0) used.push(i);
        for (let round = 0; round < 8; round++) {
            const A = Array.from({ length: 9 }, () => new Array<number>(10).fill(0));
            for (const i of used) {
                bases(normal[i * 3], normal[i * 3 + 1], normal[i * 3 + 2], b);
                const lum = 0.3 * rgb[0][i] + 0.6 * rgb[1][i] + 0.1 * rgb[2][i];
                let now = 0;
                for (let k = 0; k < 9; k++) now += b[k] * light[k];
                const w = round ? 1 / (1 + ((lum - now) / 0.06) ** 2) : 1;
                for (let r = 0; r < 9; r++) { for (let c = 0; c < 9; c++) A[r][c] += w * b[r] * b[c]; A[r][9] += w * b[r] * lum; }
            }
            for (let r = 0; r < 9; r++) A[r][r] += 1e-3 * used.length * (r ? 1 : 0) + 1e-9;
            light.set(gauss(A));
        }
        return { weight, cos, light, colors: rgb };
    });
}

function gauss(A: number[][]): number[] {
    const n = A.length;
    for (let i = 0; i < n; i++) {
        let p = i;
        for (let r = i + 1; r < n; r++) if (Math.abs(A[r][i]) > Math.abs(A[p][i])) p = r;
        [A[i], A[p]] = [A[p], A[i]];
        for (let r = 0; r < n; r++) if (r !== i && A[i][i] !== 0) { const k = A[r][i] / A[i][i]; for (let c = i; c <= n; c++) A[r][c] -= k * A[i][c]; }
    }
    return A.map((row, i) => (row[i] ? row[n] / row[i] : 0));
}

const rise = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/**
 * Bends the surface until its light and dark are the photos'. What several photos show alike though the light falls on it
 * differently is a pattern of the thing and no form, and so is what goes with its colour.
 */
export function relief(loops: Loops, mesh: Mesh, ring: Ring, photos: readonly Lit[], { unit, broad, stiff, hold, anchor, told, where, most, calm }: ReliefOptions): Mesh {
    const n = mesh.at.length / 3, triangles = mesh.index.length / 3, normal = normalsOf(mesh), { at, index } = mesh;
    const [least, from, over] = told ? RIM.last : RIM.first, views = lights(mesh, normal, photos, unit, least), b = new Float64Array(9);
    // How a triangle's slope goes with its corners' heights.
    const slope = new Float32Array(triangles * 9);
    for (let t = 0; t < triangles; t++) {
        const [i, j, k] = [index[t * 3] * 3, index[t * 3 + 1] * 3, index[t * 3 + 2] * 3], e = (p: number, q: number) => [at[q] - at[p], at[q + 1] - at[p + 1], at[q + 2] - at[p + 2]];
        const across = [e(j, k), e(k, i), e(i, j)], [u, v] = [across[2], [-across[1][0], -across[1][1], -across[1][2]]];
        const f = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], twice = Math.hypot(f[0], f[1], f[2]) + 1e-20;
        for (let q = 0; q < 3; q++) for (let c = 0; c < 3; c++) slope[t * 9 + q * 3 + c] = ((f[(c + 1) % 3] * across[q][(c + 2) % 3] - f[(c + 2) % 3] * across[q][(c + 1) % 3]) / (twice * twice)) * unit;
    }
    const Q = new Float32Array(triangles * 6), W = new Float32Array(triangles), R = new Float32Array(triangles), C = new Float32Array(triangles * 3), B = new Float32Array(triangles * 3), left: number[] = [];
    for (const { weight, cos, light, colors } of views) {
        const shade = new Float64Array(n), bright = new Float32Array(n), red = new Float32Array(n), blue = new Float32Array(n), way = new Float32Array(n * 3);
        for (let i = 0; i < n; i++) {
            const x = normal[i * 3], y = normal[i * 3 + 1], z = normal[i * 3 + 2];
            bases(x, y, z, b);
            let s = 0;
            for (let k = 0; k < 9; k++) s += b[k] * light[k];
            s = Math.max(s, 0.02);
            shade[i] = s;
            const l = light, d = [l[1] + l[4] * y + l[5] * z + 2 * l[7] * x, l[2] + l[4] * x + l[6] * z - 2 * l[7] * y, l[3] + l[5] * x + l[6] * y + 6 * l[8] * z], long = Math.hypot(d[0], d[1], d[2]) / s, by = Math.min(1, 3 / Math.max(long, 1e-6)) / s;
            for (let c = 0; c < 3; c++) way[i * 3 + c] = d[c] * by;
            if (weight[i] === 0) continue;
            const lum = 0.3 * colors[0][i] + 0.6 * colors[1][i] + 0.1 * colors[2][i];
            bright[i] = Math.log(lum / s); red[i] = Math.log(colors[0][i] / colors[1][i]); blue[i] = Math.log(colors[2][i] / colors[1][i]);
        }
        const { means: [mb, mr, mbl] } = knownAround(loops, ring, [bright, red, blue], weight, broad);
        // What goes with the colour is a stain.
        let rr = 0, rb = 0, bb = 0, xr = 0, xb = 0;
        for (let i = 0; i < n; i++) if (weight[i] > 0) {
            bright[i] -= mb[i]; red[i] -= mr[i]; blue[i] -= mbl[i];
            if (Math.abs(bright[i]) < 0.5) { rr += red[i] ** 2; rb += red[i] * blue[i]; bb += blue[i] ** 2; xr += red[i] * bright[i]; xb += blue[i] * bright[i]; }
        }
        const ridge = 1e-4 * (rr + bb) + 1e-9, det = (rr + ridge) * (bb + ridge) - rb * rb, kr = (xr * (bb + ridge) - xb * rb) / det, kb = (xb * (rr + ridge) - xr * rb) / det;
        const { means: [wide] } = knownAround(loops, ring, [bright], weight, Math.max(4, Math.round(broad / 5)));
        for (let i = 0; i < n; i++) if (weight[i] > 0) {
            // Much darker over a wide stretch is a shadow that falls on it; much lighter in a spot is a gloss.
            weight[i] *= (1 - rise(0.4, 0.75, -wide[i])) * Math.min(1, Math.max(0, (cos[i] - from) / over));
            bright[i] = Math.min(0.45, Math.max(-0.45, bright[i] - 0.8 * (kr * red[i] + kb * blue[i])));
        }
        // Where depths tell the surface, light and dark that it doesn't explain are the thing's own pattern: bark has much, plain stone little.
        const unlike = anchor && told ? Array.from(weight.keys()).filter((i) => i % 3 === 0 && weight[i] > 0.5 && anchor.pulls[0].weight[i] > 0.5).map((i) => Math.abs(bright[i])).sort((p, q) => p - q) : [];
        if (unlike.length > 300) left.push(1.48 * unlike[unlike.length >> 1]);
        for (let t = 0; t < triangles; t++) {
            const i = index[t * 3], j = index[t * 3 + 1], k = index[t * 3 + 2], w = Math.min(weight[i], weight[j], weight[k]);
            if (w === 0) continue;
            const r = (bright[i] + bright[j] + bright[k]) / 3, dx = (way[i * 3] + way[j * 3] + way[k * 3]) / 3, dy = (way[i * 3 + 1] + way[j * 3 + 1] + way[k * 3 + 1]) / 3, dz = (way[i * 3 + 2] + way[j * 3 + 2] + way[k * 3 + 2]) / 3;
            const g = t * 9, c0 = -(dx * slope[g] + dy * slope[g + 1] + dz * slope[g + 2]), c1 = -(dx * slope[g + 3] + dy * slope[g + 4] + dz * slope[g + 5]), c2 = -(dx * slope[g + 6] + dy * slope[g + 7] + dz * slope[g + 8]);
            Q[t * 6] += w * c0 * c0; Q[t * 6 + 1] += w * c0 * c1; Q[t * 6 + 2] += w * c0 * c2; Q[t * 6 + 3] += w * c1 * c1; Q[t * 6 + 4] += w * c1 * c2; Q[t * 6 + 5] += w * c2 * c2;
            W[t] += w; R[t] += w * r;
            C[t * 3] += w * c0; C[t * 3 + 1] += w * c1; C[t * 3 + 2] += w * c2;
            B[t * 3] += w * r * c0; B[t * 3 + 1] += w * r * c1; B[t * 3 + 2] += w * r * c2;
        }
    }
    // Each triangle's own shade of the thing is worked out with it: what all photos agree on goes there, at a price.
    const pattern = left.reduce((s, v) => s + v / left.length, 0), right = new Float64Array(n);
    for (let t = 0; t < triangles; t++) {
        const sure = told ? Math.min(1, (told.sure[index[t * 3]] + told.sure[index[t * 3 + 1]] + told.sure[index[t * 3 + 2]]) / 3) : 0;
        const by = 1 / (W[t] + (PLAIN / Math.max(PLAIN, pattern * (sure + (1 - sure) * UNTOLD))) ** 2), a = C[t * 3], b0 = C[t * 3 + 1], c = C[t * 3 + 2];
        Q[t * 6] -= a * a * by; Q[t * 6 + 1] -= a * b0 * by; Q[t * 6 + 2] -= a * c * by; Q[t * 6 + 3] -= b0 * b0 * by; Q[t * 6 + 4] -= b0 * c * by; Q[t * 6 + 5] -= c * c * by;
        const g = t * 9, even = calm * (1 + LONE * Math.max(0, 1 - W[t])), dot = (p: number, q: number) => even * (slope[g + p] * slope[g + q] + slope[g + p + 1] * slope[g + q + 1] + slope[g + p + 2] * slope[g + q + 2]);
        Q[t * 6] += dot(0, 0); Q[t * 6 + 1] += dot(0, 3); Q[t * 6 + 2] += dot(0, 6); Q[t * 6 + 3] += dot(3, 3); Q[t * 6 + 4] += dot(3, 6); Q[t * 6 + 5] += dot(6, 6);
        for (let k = 0; k < 3; k++) right[index[t * 3 + k]] += B[t * 3 + k] - C[t * 3 + k] * R[t] * by;
    }
    let high: Float64Array | undefined;
    for (let round = 0; round < (anchor ? 3 : 1); round++) {
        const keep = new Float64Array(n).fill(hold), to = right.slice();
        anchor?.pulls.forEach(({ pull, weight }, k) => {
            for (let i = 0; i < n; i++) if (weight[i] > 0) {
                const p = pull[i] / unit, w = (anchor.share[k] * Math.min(1, weight[i])) / (high ? (1 + ((high[i] - p) / anchor.far) ** 2) ** 1.5 : 1 + (p / (4 * anchor.far)) ** 2);
                keep[i] += w; to[i] += w * p;
            }
        });
        high = solved(loops, ring, keep, to, stiff, round ? 60 : 120, high, { index, cost: Q });
    }
    if (told) {
        const { means: [low] } = knownAround(loops, ring, [high!], new Float64Array(n).fill(1), told.steps);
        for (let i = 0; i < n; i++) high![i] -= told.sure[i] * low[i];
    }
    const out = at.slice(), along = units(eased(normal, 3, ring, 0.5));
    for (let i = 0; i < n; i++) { const h = most * Math.tanh(high![i] / most) * unit * (where ? where[i] : 1); for (let c = 0; c < 3; c++) out[i * 3 + c] += along[i * 3 + c] * h; }
    return { at: spread({ at: out, index }, ring, 1), index };
}
