import type { StagePicture3D } from "../stage3d/stage";
import { eachPixel } from "../photo-wrap/raster";
import { unwrap } from "../photo-wrap/unwrap";
import { shareIn, type Box } from "./detail";
import { normalsOf, type Mesh } from "./mesh";
import { simplified } from "./simplify";

/** A mesh light enough to show, with a place in one picture for every spot, and its fine relief in that picture. */
export interface FormModel {
    position: Float32Array;
    normal: Float32Array;
    /** From the picture's top left. */
    uv: Float32Array;
    index: Uint32Array;
    /** Which way the fine surface faces, by the picture's own right and up on the surface: a glTF normal picture. */
    relief: StagePicture3D;
}

/** Pixels free around each patch of the picture. */
const GAP = 6;

/** Of the triangles, those of a part that is to be finer. */
const PART = 0.4;

/** `detail` gets half as many triangles again as the whole has, or as many as the fine surface has there. */
export function modelOf(fine: Mesh, triangles: number, detail?: Box): FormModel {
    const light = detail ? simplified(fine, triangles * 1.5, heedOf(fine, shareIn(detail, fine.at))) : simplified(fine, triangles), facing = normalsOf(light), spacing = spacingOf(fine) * (detail ? 0.5 : 1), area = areaOf(fine);
    // As fine as the surface it is taken from, and no finer.
    const size = [1024, 2048, 4096].find((side) => Math.sqrt(area / 0.6) / side <= spacing) ?? 4096;
    const { uv, index, from } = unwrap(light.at, facing, light.index, { size, gap: GAP });
    const position = Float32Array.from({ length: from.length * 3 }, (_, i) => light.at[from[Math.floor(i / 3)] * 3 + (i % 3)]), normal = Float32Array.from(position, (_, i) => facing[from[Math.floor(i / 3)] * 3 + (i % 3)]);
    return { position, normal, uv, index, relief: baked(fine, spacing, detail, { position, normal, uv, index }, size) };
}

/** How much dearer it is to leave the fine surface at each vertex, so that the part gets its triangles. */
function heedOf(fine: Mesh, share: Float64Array): Float64Array {
    const part = areaOf({ at: fine.at, index: fine.index.filter((_, i) => { const t = i - (i % 3); return share[fine.index[t]] > 0 && share[fine.index[t + 1]] > 0 && share[fine.index[t + 2]] > 0; }) }) / areaOf(fine);
    // What an edge costs goes with the fourth power of its length, and triangles with one over its square.
    const dearer = Math.max(1, (PART / (1 - PART)) * ((1 - part) / Math.max(part, 1e-4))) ** 2;
    return share.map((v) => 1 + (dearer - 1) * v);
}

export function areaOf({ at, index }: Mesh): number {
    let sum = 0;
    for (let t = 0; t < index.length; t += 3) {
        const [a, b, c] = [index[t] * 3, index[t + 1] * 3, index[t + 2] * 3], u = [0, 1, 2].map((k) => at[b + k] - at[a + k]), v = [0, 1, 2].map((k) => at[c + k] - at[a + k]);
        sum += Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / 2;
    }
    return sum;
}

/** About how far vertices next to each other are apart. */
function spacingOf({ at, index }: Mesh): number {
    let sum = 0, count = 0;
    for (let t = 0; t < index.length; t += 3 * Math.max(1, Math.floor(index.length / 60_000))) { const a = index[t] * 3, b = index[t + 1] * 3; sum += Math.hypot(at[a] - at[b], at[a + 1] - at[b + 1], at[a + 2] - at[b + 2]); count++; }
    return sum / count;
}

/** The fine surface's normals near each spot of the light one, in the frame a renderer makes of the places in the picture. */
function baked(fine: Mesh, spacing: number, detail: Box | undefined, { position, normal, uv, index }: Omit<FormModel, "relief">, size: number): StagePicture3D {
    const wide = spacing * (detail ? 2 : 1) * 1.6, near = gridOf(fine.at, wide), facing = normalsOf(fine), data = new Uint8Array(size * size * 4), set = new Uint8Array(size * size), to = new Float64Array(3), share = detail && shareIn(detail, position);
    for (let t = 0; t < index.length; t += 3) {
        const [a, b, c] = [index[t], index[t + 1], index[t + 2]], U = (v: number) => uv[v * 2] * size, V = (v: number) => uv[v * 2 + 1] * size;
        const u1 = U(b) - U(a), v1 = V(b) - V(a), u2 = U(c) - U(a), v2 = V(c) - V(a), det = u1 * v2 - u2 * v1;
        if (det === 0) continue;
        const e1 = [0, 1, 2].map((k) => position[b * 3 + k] - position[a * 3 + k]), e2 = [0, 1, 2].map((k) => position[c * 3 + k] - position[a * 3 + k]);
        const f = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]], ff = f[0] ** 2 + f[1] ** 2 + f[2] ** 2;
        if (ff === 0) continue;
        const reach = (wide * (share && Math.min(share[a], share[b], share[c]) > 0 ? 0.5 : 1)) ** 2;
        // Which way each of the picture's axes runs on the triangle, steepest.
        const slope = (p: number, q: number) => { const g = [0, 1, 2].map((k) => (p * (e2[(k + 1) % 3] * f[(k + 2) % 3] - e2[(k + 2) % 3] * f[(k + 1) % 3]) + q * (f[(k + 1) % 3] * e1[(k + 2) % 3] - f[(k + 2) % 3] * e1[(k + 1) % 3])) / ff); return g; };
        const right = slope(u1, u2), down = slope(v1, v2), k = 1 / Math.sqrt(Math.max(right[0] ** 2 + right[1] ** 2 + right[2] ** 2, down[0] ** 2 + down[1] ** 2 + down[2] ** 2));
        eachPixel(U(a), V(a), U(b), V(b), U(c), V(c), 0, 0, size, size, (x, y, bb, cc) => {
            const aa = 1 - bb - cc, p = [0, 1, 2].map((i) => position[a * 3 + i] * aa + position[b * 3 + i] * bb + position[c * 3 + i] * cc);
            let nx = normal[a * 3] * aa + normal[b * 3] * bb + normal[c * 3] * cc, ny = normal[a * 3 + 1] * aa + normal[b * 3 + 1] * bb + normal[c * 3 + 1] * cc, nz = normal[a * 3 + 2] * aa + normal[b * 3 + 2] * bb + normal[c * 3 + 2] * cc;
            const l = Math.hypot(nx, ny, nz) || 1;
            nx /= l; ny /= l; nz /= l;
            to.fill(0);
            near(p[0], p[1], p[2], (i, d) => {
                const same = facing[i * 3] * nx + facing[i * 3 + 1] * ny + facing[i * 3 + 2] * nz;
                if (d > reach || same <= 0.1) return;
                const w = Math.exp((-3 * d) / reach) * same;
                for (let q = 0; q < 3; q++) to[q] += facing[i * 3 + q] * w;
            });
            const at = y * size + x, flat = (v: number[]) => { const d = v[0] * nx + v[1] * ny + v[2] * nz; return [(v[0] - d * nx) * k, (v[1] - d * ny) * k, (v[2] - d * nz) * k]; };
            const r = flat(right), u = flat(down).map((v) => -v), long = Math.hypot(...to), z = long > 0 ? (to[0] * nx + to[1] * ny + to[2] * nz) / long : 1;
            // Two axes not quite square to each other: what of each makes the normal.
            const rr = r[0] ** 2 + r[1] ** 2 + r[2] ** 2, uu = u[0] ** 2 + u[1] ** 2 + u[2] ** 2, ru = r[0] * u[0] + r[1] * u[1] + r[2] * u[2], dr = long > 0 ? (to[0] * r[0] + to[1] * r[1] + to[2] * r[2]) / long : 0, du = long > 0 ? (to[0] * u[0] + to[1] * u[1] + to[2] * u[2]) / long : 0, all = rr * uu - ru * ru;
            const px = all > 1e-6 ? (dr * uu - du * ru) / all : 0, py = all > 1e-6 ? (du * rr - dr * ru) / all : 0, m = Math.hypot(px, py, z) || 1;
            data[at * 4] = Math.round((px / m) * 127.5 + 127.5); data[at * 4 + 1] = Math.round((py / m) * 127.5 + 127.5); data[at * 4 + 2] = Math.round((z / m) * 127.5 + 127.5);
            set[at] = 1;
        });
    }
    // Around each patch its own rim goes on, which a smaller picture mixes in.
    for (let round = 0; round < GAP; round++) {
        const before = set.slice();
        for (let y = 1; y < size - 1; y++) for (let x = 1; x < size - 1; x++) {
            const at = y * size + x;
            if (before[at]) continue;
            for (const j of [at - 1, at + 1, at - size, at + size]) if (before[j]) { data.copyWithin(at * 4, j * 4, j * 4 + 3); set[at] = 1; break; }
        }
    }
    for (let i = 0; i < set.length; i++) { if (!set[i]) { data[i * 4] = data[i * 4 + 1] = 128; data[i * 4 + 2] = 255; } data[i * 4 + 3] = 255; }
    return { width: size, height: size, data };
}

/** Calls back with the places within `cell` of one, and how far each is, squared. */
function gridOf(at: Float64Array, cell: number): (x: number, y: number, z: number, hit: (i: number, far: number) => void) => void {
    const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity], n = at.length / 3;
    for (let i = 0; i < at.length; i++) { const c = i % 3; if (at[i] < low[c]) low[c] = at[i]; if (at[i] > high[c]) high[c] = at[i]; }
    const [nx, ny, nz] = low.map((v, c) => Math.floor((high[c] - v) / cell) + 1), slots = Math.min(nx * ny * nz, 1 << 22), start = new Uint32Array(slots + 1), key = new Uint32Array(n);
    const keyOf = (i: number, j: number, k: number) => ((k * ny + j) * nx + i) % slots;
    for (let i = 0; i < n; i++) { key[i] = keyOf(Math.floor((at[i * 3] - low[0]) / cell), Math.floor((at[i * 3 + 1] - low[1]) / cell), Math.floor((at[i * 3 + 2] - low[2]) / cell)); start[key[i] + 1]++; }
    for (let s = 0; s < slots; s++) start[s + 1] += start[s];
    const next = start.slice(0, slots), list = new Uint32Array(n);
    for (let i = 0; i < n; i++) list[next[key[i]]++] = i;
    return (x, y, z, hit) => {
        const a = Math.floor((x - low[0]) / cell), b = Math.floor((y - low[1]) / cell), c = Math.floor((z - low[2]) / cell);
        for (let k = Math.max(0, c - 1); k <= Math.min(nz - 1, c + 1); k++) for (let j = Math.max(0, b - 1); j <= Math.min(ny - 1, b + 1); j++) for (let i = Math.max(0, a - 1); i <= Math.min(nx - 1, a + 1); i++) {
            const s = keyOf(i, j, k);
            for (let e = start[s]; e < start[s + 1]; e++) { const v = list[e]; hit(v, (at[v * 3] - x) ** 2 + (at[v * 3 + 1] - y) ** 2 + (at[v * 3 + 2] - z) ** 2); }
        }
    };
}
