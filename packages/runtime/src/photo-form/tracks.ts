import type { Look } from "./depths";
import { matrixOf } from "./lens";
import { normalsOf, type Mesh } from "./mesh";
import { sampled } from "./plane";
import { seen, sightOf } from "./raster";

/** A spot of the surface found in several photos: x and y in each, `null` where not. */
export interface Track { at: [number, number, number]; pixels: ([number, number] | null)[] }

export interface TrackOptions { most: number; /** Pixels around where the cameras have it. */ search: number; unit: number }

/** Finds small pieces of the surface again in the photos that see them, on their own wherever they are and not only where the cameras say. */
export function findTracks(mesh: Mesh, photos: readonly Look[], { most, search, unit }: TrackOptions): Track[] {
    const normal = normalsOf(mesh), n = mesh.at.length / 3, points = photos.map((p) => seen(mesh.at, p.lens)), sights = photos.map((p, v) => sightOf(mesh, p.lens, points[v]));
    const HALF = 6, SIDE = 2 * HALF + 1, AREA = SIDE * SIDE, reach = HALF * 1.5;
    const cosine = (v: number, i: number) => {
        const { lens } = photos[v], e = [0, 1, 2].map((c) => lens.eye[c] - mesh.at[i * 3 + c]);
        return (e[0] * normal[i * 3] + e[1] * normal[i * 3 + 1] + e[2] * normal[i * 3 + 2]) / Math.hypot(e[0], e[1], e[2]);
    };
    const open = (v: number, i: number) => {
        const x = Math.floor(points[v][i * 3]), y = Math.floor(points[v][i * 3 + 1]), { width, height, depth } = sights[v];
        if (x < reach + 2 || y < reach + 2 || x >= width - reach - 2 || y >= height - reach - 2) return false;
        return depth[y * width + x] + 5 * unit > points[v][i * 3 + 2] && cosine(v, i) > 0.35;
    };
    // The richest spots, spread out: the best of each cell of a coarse grid.
    const cells = new Map<string, { i: number; ref: number; rich: number }>(), size = spacing(mesh, most * 3);
    for (let i = 0; i < n; i++) {
        const views = photos.map((_, v) => v).filter((v) => open(v, i));
        if (views.length < 2) continue;
        // From between the others, so that no pair is further apart than it has to be.
        const ref = views.reduce((b, v) => (cosine(v, i) > cosine(b, i) ? v : b));
        const { pattern } = photos[ref], x = points[ref][i * 3], y = points[ref][i * 3 + 1], c = sampled(pattern, x, y);
        let rich = 0;
        for (const [a, b] of [[4, 0], [-4, 0], [0, 4], [0, -4], [3, 3], [-3, -3], [3, -3], [-3, 3]]) rich += Math.abs(sampled(pattern, x + a, y + b) - c);
        const key = [0, 1, 2].map((k) => Math.floor(mesh.at[i * 3 + k] / size)).join(), kept = cells.get(key);
        if (!kept || rich > kept.rich) cells.set(key, { i, ref, rich });
    }
    const picked = [...cells.values()].sort((a, b) => b.rich - a.rich).slice(0, most), out: Track[] = [];
    const patch = new Float64Array(AREA), theirs = new Float64Array(AREA), px = new Float64Array(AREA), py = new Float64Array(AREA);
    const wide = 2 * search + 1, scores = new Float64Array(wide * wide);
    for (const { i, ref } of picked) {
        const at = [mesh.at[i * 3], mesh.at[i * 3 + 1], mesh.at[i * 3 + 2]] as [number, number, number], nn = [normal[i * 3], normal[i * 3 + 1], normal[i * 3 + 2]];
        const h = Math.abs(nn[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0], cross = (a: number[], b: number[]) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
        const u0 = cross(nn, h), l = Math.hypot(...u0), u = u0.map((v) => v / l), w = cross(nn, u), step = 1.5 * unit;
        const project = (v: number) => {
            const m = matrixOf(photos[v].lens);
            for (let b = 0, k = 0; b < SIDE; b++) for (let a = 0; a < SIDE; a++, k++) {
                const p = [0, 1, 2].map((c) => at[c] + (u[c] * (a - HALF) + w[c] * (b - HALF)) * step), d = m[8] * p[0] + m[9] * p[1] + m[10] * p[2] + m[11];
                px[k] = (m[0] * p[0] + m[1] * p[1] + m[2] * p[2] + m[3]) / d; py[k] = (m[4] * p[0] + m[5] * p[1] + m[6] * p[2] + m[7]) / d;
            }
        };
        const even = (list: Float64Array) => { let s = 0; for (const v of list) s += v; s /= AREA; let q = 0; for (let k = 0; k < AREA; k++) { list[k] -= s; q += list[k] * list[k]; } q = Math.sqrt(q) + 15; for (let k = 0; k < AREA; k++) list[k] /= q; };
        project(ref);
        for (let k = 0; k < AREA; k++) patch[k] = sampled(photos[ref].pattern, px[k], py[k]);
        even(patch);
        const pixels: Track["pixels"] = photos.map((_, v) => (v === ref ? [points[v][i * 3], points[v][i * 3 + 1]] : null));
        let count = 1;
        for (let v = 0; v < photos.length; v++) {
            if (v === ref || !open(v, i)) continue;
            project(v);
            const score = (dx: number, dy: number) => { for (let k = 0; k < AREA; k++) theirs[k] = sampled(photos[v].pattern, px[k] + dx, py[k] + dy); even(theirs); let s = 0; for (let k = 0; k < AREA; k++) s += theirs[k] * patch[k]; return s; };
            let best = 0;
            for (let b = 0; b < wide; b++) for (let a = 0; a < wide; a++) { const s = score(a - search, b - search); scores[b * wide + a] = s; if (s > scores[best]) best = b * wide + a; }
            const a = best % wide, b = (best - a) / wide;
            if (scores[best] < 0.72 || a === 0 || b === 0 || a === wide - 1 || b === wide - 1) continue;
            // Another place as good would make it a coin toss.
            let second = -1;
            for (let k = 0; k < scores.length; k++) if (Math.max(Math.abs((k % wide) - a), Math.abs(Math.floor(k / wide) - b)) > 3 && scores[k] > second) second = scores[k];
            if (second > scores[best] - 0.1) continue;
            const part = (p: number, q: number, r: number) => Math.max(-1, Math.min(1, (0.5 * (p - r)) / (p - 2 * q + r - 1e-9)));
            pixels[v] = [points[v][i * 3] + a - search + part(scores[best - 1], scores[best], scores[best + 1]), points[v][i * 3 + 1] + b - search + part(scores[best - wide], scores[best], scores[best + wide])];
            count++;
        }
        if (count > 1) out.push({ at, pixels });
    }
    return out;
}

/** The side of a cube, so that about `count` of them hold the surface. */
function spacing({ at, index }: Mesh, count: number): number {
    let area = 0;
    for (let t = 0; t < index.length; t += 3) {
        const [a, b, c] = [index[t] * 3, index[t + 1] * 3, index[t + 2] * 3], u = [0, 1, 2].map((k) => at[b + k] - at[a + k]), v = [0, 1, 2].map((k) => at[c + k] - at[a + k]);
        area += Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / 2;
    }
    return Math.sqrt(area / count);
}
