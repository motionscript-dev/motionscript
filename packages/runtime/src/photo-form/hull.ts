import { signedDistances, type DistanceField } from "../stage3d/mask-geometry";
import { matrixOf, type Lens } from "./lens";
import type { Plane } from "./plane";
import { volumeOf, type Volume } from "./volume";

/** A photo's outline: where the subject is, and where nothing can be said. */
export interface Outline {
    lens: Lens;
    /** 1 on the subject. */
    inside: Plane;
    /** 1 where something hides it or may. */
    hidden: Plane | null;
}

/** Pixels from the outline, above 0 outside. */
export const edgeDistances = ({ inside }: Outline): DistanceField => signedDistances({ width: inside.width, height: inside.height, data: Uint8Array.from(inside.data, (v) => (v > 0.5 ? 1 : 0)) });

/** Where the photos look, and about how large what they show is. */
export function placeOf(outlines: readonly Outline[]): { middle: [number, number, number]; size: number } {
    const rays = outlines.map(({ lens, inside: { width, height, data } }) => {
        let x0 = width, x1 = 0, y0 = height, y1 = 0;
        for (let i = 0; i < data.length; i++) if (data[i] > 0.5) { const x = i % width, y = (i - x) / width; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
        const a = ((x0 + x1) / 2 - lens.cx) / lens.focal, b = (lens.cy - (y0 + y1) / 2) / lens.focal;
        const d = [0, 1, 2].map((c) => lens.forward[c] + lens.right[c] * a + lens.up[c] * b), l = Math.hypot(...d);
        return { eye: lens.eye, way: d.map((v) => v / l), across: Math.max(x1 - x0, y1 - y0) / lens.focal, lens };
    });
    // The place nearest to all their middle rays.
    const A = [0, 0, 0, 0, 0, 0, 0, 0, 0], q = [0, 0, 0];
    for (const { eye, way } of rays) for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) { const m = (r === c ? 1 : 0) - way[r] * way[c]; A[r * 3 + c] += m; q[r] += m * eye[c]; }
    const det = (m: number[]) => m[0] * (m[4] * m[8] - m[5] * m[7]) - m[1] * (m[3] * m[8] - m[5] * m[6]) + m[2] * (m[3] * m[7] - m[4] * m[6]);
    const all = det(A), middle = [0, 1, 2].map((c) => det(A.map((v, i) => (i % 3 === c ? q[Math.floor(i / 3)] : v))) / all) as [number, number, number];
    const size = Math.max(...rays.map(({ eye, across, lens }) => across * [0, 1, 2].reduce((s, c) => s + (middle[c] - eye[c]) * lens.forward[c], 0)));
    return { middle, size };
}

/** 1 where a cube may be of the subject by every outline, 0 where one shows the background, between along the edge. */
export function carved(outlines: readonly Outline[], into: Volume, distances = outlines.map(edgeDistances)): Volume {
    into.data.fill(1);
    outlines.forEach((outline, v) => carve(into, outline, distances[v]));
    return into;
}

export function carve({ nx, ny, nz, origin, cell, data }: Volume, { lens, hidden }: Outline, distance: DistanceField, slack = 0): void {
    const m = matrixOf(lens);
    for (let k = 0, i = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let l = 0; l < nx; l++, i++) {
        if (data[i] === 0) continue;
        const x = origin[0] + l * cell, y = origin[1] + j * cell, z = origin[2] + k * cell, w = m[8] * x + m[9] * y + m[10] * z + m[11];
        const u = (m[0] * x + m[1] * y + m[2] * z + m[3]) / w, v = (m[4] * x + m[5] * y + m[6] * z + m[7]) / w;
        if (!(w > 0)) continue;
        if (hidden && u >= 0 && v >= 0 && u < lens.width && v < lens.height && hidden.data[Math.floor(v) * lens.width + Math.floor(u)] > 0.5) continue;
        // Past the picture's side it is as on that side: a subject the picture cuts goes on, any other does not.
        const keep = 0.5 - (distance.near(u - 0.5, v - 0.5) - slack) / ((cell * lens.focal) / w);
        if (keep < data[i]) data[i] = Math.max(0, keep);
    }
}

/** What lies between two planes across `way`, which stand at `from` and `to` along it from `middle`. */
export interface Slab { way: readonly number[]; middle: readonly number[]; from: number; to: number }

function cut({ nx, ny, nz, origin, cell, data }: Volume, { way, middle, from, to }: Slab): void {
    for (let k = 0, i = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let l = 0; l < nx; l++, i++) {
        const at = (origin[0] + l * cell - middle[0]) * way[0] + (origin[1] + j * cell - middle[1]) * way[1] + (origin[2] + k * cell - middle[2]) * way[2];
        data[i] = Math.min(data[i], Math.max(0, 0.5 + Math.min(at - from, to - at) / cell));
    }
}

/** Everything the outlines leave, `cells` cubes along its longest side; of that only what is in the `slab`, if there is one. */
export function hullOf(outlines: readonly Outline[], cells: number, slab?: Slab): Volume {
    const within = (into: Volume) => { carved(outlines, into, distances); if (slab) cut(into, slab); return into; };
    const distances = outlines.map(edgeDistances), { middle, size } = placeOf(outlines);
    let min = middle.map((v) => v - size * 1.1), max = middle.map((v) => v + size * 1.1);
    for (const count of [72, 144]) {
        const cell = Math.max(...max.map((v, c) => v - min[c])) / count, hull = within(volumeOf(min, max, cell, 1));
        const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
        for (let k = 0, i = 0; k < hull.nz; k++) for (let j = 0; j < hull.ny; j++) for (let l = 0; l < hull.nx; l++, i++) if (hull.data[i] > 0) [l, j, k].forEach((v, c) => { const at = hull.origin[c] + v * cell; low[c] = Math.min(low[c], at - cell); high[c] = Math.max(high[c], at + cell); });
        min = low; max = high;
    }
    if (!(max[0] > min[0])) throw new Error("no hull");
    return within(volumeOf(min, max, Math.max(...max.map((v, c) => v - min[c])) / cells, 3));
}

/** Along every pixel's ray, where it goes into the body first and leaves it last; in depth before the lens, `Infinity` and 0 where it misses it. */
export function spans({ nx, ny, nz, origin, cell, data }: Volume, lens: Lens, level = 0.5): { from: Float32Array; to: Float32Array } {
    const { width, height } = lens, from = new Float32Array(width * height).fill(Infinity), to = new Float32Array(width * height), m = matrixOf(lens);
    // Each cube on the body's skin is drawn as a square as large as it looks.
    const plane = nx * ny, solid = (i: number) => data[i] > level;
    for (let k = 1; k < nz - 1; k++) for (let j = 1; j < ny - 1; j++) for (let l = 1; l < nx - 1; l++) {
        const i = k * plane + j * nx + l;
        if (!solid(i) || (solid(i - 1) && solid(i + 1) && solid(i - nx) && solid(i + nx) && solid(i - plane) && solid(i + plane))) continue;
        const x = origin[0] + l * cell, y = origin[1] + j * cell, z = origin[2] + k * cell, w = m[8] * x + m[9] * y + m[10] * z + m[11];
        const u = (m[0] * x + m[1] * y + m[2] * z + m[3]) / w, v = (m[4] * x + m[5] * y + m[6] * z + m[7]) / w, r = (cell * lens.focal * 0.75) / w;
        for (let b = Math.max(0, Math.floor(v - r)); b <= Math.min(height - 1, Math.floor(v + r)); b++) for (let a = Math.max(0, Math.floor(u - r)); a <= Math.min(width - 1, Math.floor(u + r)); a++) {
            const p = b * width + a;
            if (w - cell < from[p]) from[p] = w - cell;
            if (w + cell > to[p]) to[p] = w + cell;
        }
    }
    return { from, to };
}
