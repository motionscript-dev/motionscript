// What copies are scattered on, as triangles: in which space, where its edges are, and which point of it is nearest.

import { hash3D, invert4, multiply4, turned3D, type BufferGeometry3D, type Matrix4, type ScatterPlan3D } from "@motionscript/core";

export interface SurfaceMesh {
    mesh: BufferGeometry3D;
    at: Matrix4 | null;
}

/** The cosine of the angle between two faces above which the edge they share is one to stay away from, and of half of it. */
const SHARP = 0.6;
const HALF_SHARP = Math.sqrt((1 + SHARP) / 2);

/**
 * `meshes` in a space that moves and turns with the first of them, and where that space is. Copies are placed in there, so a
 * surface that moves carries them along. Its scale stays in it: a metre is a metre. Of a sheared one it can't be told apart.
 */
export function framed<T extends { at: Matrix4 | null }>(meshes: readonly T[]): { frame: Matrix4 | null; meshes: readonly T[] } {
    const m = meshes[0]?.at;
    if (!m) return { frame: null, meshes };
    const long = [0, 4, 8].map((c) => Math.sqrt(m[c] * m[c] + m[c + 1] * m[c + 1] + m[c + 2] * m[c + 2]));
    const along = (a: number, b: number) => Math.abs(m[a] * m[b] + m[a + 1] * m[b + 1] + m[a + 2] * m[b + 2]) / (long[a / 4] * long[b / 4]);
    if (!(along(0, 4) < 1e-6 && along(0, 8) < 1e-6 && along(4, 8) < 1e-6) || !m.every(Number.isFinite)) return { frame: null, meshes };
    const flip = m[0] * (m[5] * m[10] - m[6] * m[9]) + m[1] * (m[6] * m[8] - m[4] * m[10]) + m[2] * (m[4] * m[9] - m[5] * m[8]) < 0 ? -1 : 1;
    const by = [long[0] * flip, long[1], long[2]];
    const frame = [0, 1, 2].flatMap((c) => [m[c * 4] / by[c], m[c * 4 + 1] / by[c], m[c * 4 + 2] / by[c], 0]).concat(m[12], m[13], m[14], 1) as unknown as Matrix4;
    const back = invert4(frame);
    if (!back) return { frame: null, meshes };
    const own = [steady(by[0]), 0, 0, 0, 0, steady(by[1]), 0, 0, 0, 0, steady(by[2]), 0, 0, 0, 0, 1] as unknown as Matrix4;
    return { frame, meshes: meshes.map((s, i) => ({ ...s, at: i === 0 ? own : (multiply4(back, s.at ?? ([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] as unknown as Matrix4)).map(steady) as unknown as Matrix4) })) };
}

/** Without the last digits, which a turn changes. */
const steady = (v: number) => Math.round(v * 1e8) / 1e8 + 0;

/** The way that is up around the scatter, as seen in its surface's space. */
export function upIn(frame: Matrix4 | null): readonly [number, number, number] {
    return frame ? [steady(frame[1]), steady(frame[5]), steady(frame[9])] : [0, 1, 0];
}

/** Triangles in the surface's space: three corners and three normals each, and the way each faces. */
export interface Surface {
    /** Where that space is in the scatter's. */
    frame: Matrix4 | null;
    n: number;
    corner: Float64Array;
    normal: Float64Array;
    face: Float64Array;
    area: number;
    min: [number, number, number];
    max: [number, number, number];
}

export function surfaceOf(meshes: readonly SurfaceMesh[], part = "", frame: Matrix4 | null = null): Surface {
    let most = 0;
    for (const { mesh } of meshes) most += (mesh.index?.length ?? mesh.position.length / 3) / 3;
    const corner = new Float64Array(Math.ceil(most) * 9), normal = new Float64Array(corner.length), face = new Float64Array(Math.ceil(most) * 3);
    const min: [number, number, number] = [Infinity, Infinity, Infinity], max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    let n = 0, area = 0;
    const p = new Float64Array(9), q = new Float64Array(9);
    for (const { mesh, at } of meshes) {
        const { position, index, parts } = mesh, own = mesh.computeNormals ? undefined : mesh.normal;
        const m = at ?? [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
        // What turns a normal along: the matrix's cofactors.
        const c = [
            m[5] * m[10] - m[6] * m[9], m[6] * m[8] - m[4] * m[10], m[4] * m[9] - m[5] * m[8],
            m[2] * m[9] - m[1] * m[10], m[0] * m[10] - m[2] * m[8], m[1] * m[8] - m[0] * m[9],
            m[1] * m[6] - m[2] * m[5], m[2] * m[4] - m[0] * m[6], m[0] * m[5] - m[1] * m[4],
        ];
        const mirrored = m[0] * c[0] + m[1] * c[1] + m[2] * c[2] < 0 ? -1 : 1;
        const vertices = index?.length ?? position.length / 3;
        const runs = part === "" ? [{ start: 0, count: vertices }] : (parts ?? []).filter((r) => r.name === part);
        for (const run of runs) for (let t = run.start; t + 2 < Math.min(run.start + run.count, vertices); t += 3) {
            for (let k = 0; k < 3; k++) {
                const v = (index ? index[t + k] : t + k) * 3, x = position[v], y = position[v + 1], z = position[v + 2];
                p[k * 3] = m[0] * x + m[4] * y + m[8] * z + m[12];
                p[k * 3 + 1] = m[1] * x + m[5] * y + m[9] * z + m[13];
                p[k * 3 + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
                if (own) {
                    const a = own[v], b = own[v + 1], d = own[v + 2];
                    q[k * 3] = (c[0] * a + c[3] * b + c[6] * d) * mirrored;
                    q[k * 3 + 1] = (c[1] * a + c[4] * b + c[7] * d) * mirrored;
                    q[k * 3 + 2] = (c[2] * a + c[5] * b + c[8] * d) * mirrored;
                }
            }
            const ax = p[3] - p[0], ay = p[4] - p[1], az = p[5] - p[2], bx = p[6] - p[0], by = p[7] - p[1], bz = p[8] - p[2];
            const nx = (ay * bz - az * by) * mirrored, ny = (az * bx - ax * bz) * mirrored, nz = (ax * by - ay * bx) * mirrored;
            const l = Math.sqrt(nx * nx + ny * ny + nz * nz);
            if (!(l > 1e-18) || l === Infinity) continue;
            corner.set(p, n * 9);
            face[n * 3] = nx / l; face[n * 3 + 1] = ny / l; face[n * 3 + 2] = nz / l;
            for (let k = 0; k < 9; k++) normal[n * 9 + k] = own ? q[k] : face[n * 3 + k % 3];
            for (let k = 0; k < 9; k++) { min[k % 3] = Math.min(min[k % 3], p[k]); max[k % 3] = Math.max(max[k % 3], p[k]); }
            area += l / 2;
            n++;
        }
    }
    return { frame, n, corner: corner.subarray(0, n * 9), normal, face, area, min, max };
}

interface Edge {
    a: number;
    b: number;
    faces: [number, number];
    /** How many faces share it. */
    n: number;
    sharp: boolean;
}

/**
 * Two ends for each edge copies stay `edge` away from: an open one, one between two faces at a sharp angle, one that eases into
 * another way within half of `edge`, and the border of what `slope` leaves.
 */
function edgesOf(s: Surface, edge: number, slope: ScatterPlan3D["slope"]): Float64Array {
    const grain = Math.max(s.max[0] - s.min[0], s.max[1] - s.min[1], s.max[2] - s.min[2], 1e-9) * 1e-6;
    const ids = new Map<string, number>();
    const id = (at: number) => {
        const key = `${Math.round(s.corner[at] / grain)},${Math.round(s.corner[at + 1] / grain)},${Math.round(s.corner[at + 2] / grain)}`;
        let known = ids.get(key);
        if (known === undefined) ids.set(key, (known = ids.size));
        return known;
    };
    const { face } = s, cosine = (t: number, u: number) => face[t * 3] * face[u * 3] + face[t * 3 + 1] * face[u * 3 + 1] + face[t * 3 + 2] * face[u * 3 + 2];
    const known = new Map<number, number>(), edges: Edge[] = [], of = new Int32Array(s.n * 3).fill(-1);
    for (let t = 0; t < s.n; t++) {
        const corners = [0, 3, 6].map((k) => t * 9 + k), names = corners.map(id);
        // A sliver, as at a ball's pole: it would have its one edge twice.
        if (names[0] === names[1] || names[1] === names[2] || names[2] === names[0]) continue;
        for (let k = 0; k < 3; k++) {
            const a = names[k], b = names[(k + 1) % 3];
            const key = Math.min(a, b) * 67108864 + Math.max(a, b);
            let at = known.get(key);
            if (at === undefined) {
                known.set(key, (at = edges.length));
                edges.push({ a: corners[k], b: corners[(k + 1) % 3], faces: [t, -1], n: 1, sharp: false });
            } else {
                const e = edges[at];
                if (e.n++ === 1) e.faces[1] = t;
                if (cosine(e.faces[0], t) < SHARP) e.sharp = true;
            }
            of[t * 3 + k] = at;
        }
    }
    const up = upIn(s.frame), stands = slope && (() => {
        const low = turned3D(slope[1] / 360)[0] - 1e-9, high = turned3D(slope[0] / 360)[0] + 1e-9;
        return (t: number) => { const c = face[t * 3] * up[0] + face[t * 3 + 1] * up[1] + face[t * 3 + 2] * up[2]; return c >= low && c <= high; };
    })();
    const eased = easing(s, edge / 2, edges, of, cosine);
    const out: number[] = [];
    edges.forEach((e, i) => {
        const [t, u] = e.faces;
        if (e.n === 1 || e.sharp || (stands && stands(t) !== stands(u)) || eased(i)) for (const at of [e.a, e.b]) out.push(s.corner[at], s.corner[at + 1], s.corner[at + 2]);
    });
    return Float64Array.from(out);
}

/** A quarter of a sharp turn, in radians. */
const SLIGHT = 0.23;
/** Faces looked at for one edge, at the most. */
const MOST_FACES = 2000;

/**
 * Whether a surface that goes on straight up to edge `i` turns away behind it, by a sharp edge's angle within `far`. What is round
 * all over turns as much before as after, and has none.
 */
function easing(s: Surface, far: number, edges: readonly Edge[], of: Int32Array, cosine: (t: number, u: number) => number): (i: number) => boolean {
    const seen = new Int32Array(s.n).fill(-1), waiting: { t: number; turn: number }[] = [];
    let run = 0;
    /** Whether from edge `i` over face `t`, within `far`, there is one turned from `from` by more than `most` (a cosine). The most turned go first. */
    const turns = (i: number, t: number, from: number, most: number): boolean => {
        const e = edges[i], c = s.corner, mx = (c[e.a] + c[e.b]) / 2, my = (c[e.a + 1] + c[e.b + 1]) / 2, mz = (c[e.a + 2] + c[e.b + 2]) / 2;
        run++;
        waiting.length = 0;
        seen[from] = seen[t] = run;
        waiting.push({ t, turn: cosine(from, t) });
        for (let n = 0; waiting.length > 0 && n < MOST_FACES; n++) {
            const { t: at, turn } = waiting.pop()!;
            if (turn < most) return true;
            for (let k = 0; k < 3; k++) {
                const next = of[at * 3 + k];
                if (next < 0 || next === i) continue;
                const g = edges[next], u = g.faces[0] === at ? g.faces[1] : g.faces[0];
                if (g.n !== 2 || u < 0 || seen[u] === run || segment2(c, g.a, g.b, mx, my, mz) > far * far) continue;
                seen[u] = run;
                const one = { t: u, turn: cosine(from, u) };
                // Near enough in order: it only makes the search short.
                if (waiting.length > 0 && waiting[waiting.length - 1].turn < one.turn) waiting.splice(waiting.length - 1, 0, one);
                else waiting.push(one);
            }
        }
        return false;
    };
    /** Twice a face's area: over an edge's length, how deep it is behind that. */
    const deep = (t: number) => {
        const c = s.corner, o = t * 9, ax = c[o + 3] - c[o], ay = c[o + 4] - c[o + 1], az = c[o + 5] - c[o + 2], bx = c[o + 6] - c[o], by = c[o + 7] - c[o + 1], bz = c[o + 8] - c[o + 2];
        return Math.sqrt((ay * bz - az * by) ** 2 + (az * bx - ax * bz) ** 2 + (ax * by - ay * bx) ** 2);
    };
    return (i) => {
        const { faces: [t, u], n, sharp } = edges[i];
        if (n !== 2 || sharp) return false;
        const turn = cosine(t, u);
        if (turn > 1 - 1e-6) return false;
        // One that bends far too little for its faces' width needn't be followed.
        const c = s.corner, { a, b } = edges[i], long = c.slice(b, b + 3).reduce((sum, v, k) => sum + (v - c[a + k]) ** 2, 0);
        if (2 * (1 - turn) * far * far < (SLIGHT * SLIGHT) * Math.min(deep(t), deep(u)) ** 2 / long) return false;
        return (!turns(i, t, t, HALF_SHARP) && turns(i, u, t, SHARP)) || (!turns(i, u, u, HALF_SHARP) && turns(i, t, u, SHARP));
    };
}

/** Things by the cells of a grid they touch. */
export class Grid {
    private readonly cells = new Map<number, number[]>();
    constructor(private readonly side: number) { }
    private static key(x: number, y: number, z: number): number { return hash3D(x, y, z, 5) * 1048576 + ((x & 127) << 13 | (y & 63) << 7 | (z & 127)); }
    cell(v: number): number { return Math.floor(v / this.side); }
    add(x: number, y: number, z: number, what: number): void {
        const key = Grid.key(x, y, z), list = this.cells.get(key);
        if (list) list.push(what);
        else this.cells.set(key, [what]);
    }
    /** Whether any `what` in the cells within `reach` of a point is one `found` says yes to. */
    some(x: number, y: number, z: number, reach: number, found: (what: number) => boolean): boolean {
        for (let i = this.cell(x - reach); i <= this.cell(x + reach); i++) for (let j = this.cell(y - reach); j <= this.cell(y + reach); j++) for (let k = this.cell(z - reach); k <= this.cell(z + reach); k++) {
            const list = this.cells.get(Grid.key(i, j, k));
            if (list) for (const what of list) if (found(what)) return true;
        }
        return false;
    }
}

/** Whether a point is nearer than `edge` to one of the surface's edges. */
export function nearEdges(s: Surface, edge: number, slope: ScatterPlan3D["slope"]): (x: number, y: number, z: number) => boolean {
    const ends = edgesOf(s, edge, slope), long = ends.length / 6;
    if (long === 0) return () => false;
    // Long edges touch many cells, so these are no smaller than what makes a few thousand of them.
    const side = Math.max(edge, (s.max[0] - s.min[0] + s.max[1] - s.min[1] + s.max[2] - s.min[2]) / 200), grid = new Grid(side);
    // An edge may cut a cell's corner between the points it is followed by.
    const reach = edge + side / 2;
    for (let e = 0; e < long; e++) {
        const o = e * 6, steps = [0, 1, 2].reduce((most, k) => Math.max(most, Math.abs(grid.cell(ends[o + k]) - grid.cell(ends[o + 3 + k]))), 0) * 2 + 1;
        let last = "";
        for (let i = 0; i <= steps; i++) {
            const at = [0, 1, 2].map((k) => grid.cell(ends[o + k] + (ends[o + 3 + k] - ends[o + k]) * (i / steps)));
            const key = at.join();
            if (key !== last) grid.add(at[0], at[1], at[2], e);
            last = key;
        }
    }
    return (x, y, z) => grid.some(x, y, z, reach, (e) => distanceToSegment2(ends, e * 6, x, y, z) < edge * edge);
}

/** The square of the distance to the segment whose two ends follow each other from `o` on. */
export const distanceToSegment2 = (p: ArrayLike<number>, o: number, x: number, y: number, z: number): number => segment2(p, o, o + 3, x, y, z);

function segment2(p: ArrayLike<number>, a: number, b: number, x: number, y: number, z: number): number {
    const dx = p[b] - p[a], dy = p[b + 1] - p[a + 1], dz = p[b + 2] - p[a + 2];
    const l = dx * dx + dy * dy + dz * dz;
    const t = l > 0 ? Math.min(Math.max(((x - p[a]) * dx + (y - p[a + 1]) * dy + (z - p[a + 2]) * dz) / l, 0), 1) : 0;
    const ex = x - p[a] - dx * t, ey = y - p[a + 1] - dy * t, ez = z - p[a + 2] - dz * t;
    return ex * ex + ey * ey + ez * ez;
}

const LEAF = 8;

/** Which point of `s` is nearest to one, and the way up there: of two as near, the one of the first triangle. */
export function nearestOn(s: Surface): (x: number, y: number, z: number) => { at: [number, number, number]; up: [number, number, number] } | null {
    const { corner: c, normal: n } = s;
    // Triangles by where they are, a few to a box, and boxes two by two in larger ones: the two in box `i` are 2i and 2i + 1.
    const order = new Float64Array(s.n), step = Math.max(s.max[0] - s.min[0], s.max[1] - s.min[1], s.max[2] - s.min[2], 1e-9) / 1023;
    for (let t = 0; t < s.n; t++) {
        const cell = (k: number) => spread(Math.floor(((c[t * 9 + k] + c[t * 9 + 3 + k] + c[t * 9 + 6 + k]) / 3 - s.min[k]) / step));
        order[t] = (cell(0) + cell(1) * 2 + cell(2) * 4) * 4194304 + t;
    }
    order.sort();
    let leaves = 1;
    while (leaves * LEAF < s.n) leaves *= 2;
    const boxes = new Float64Array(leaves * 12).map((_, i) => (i % 6 < 3 ? Infinity : -Infinity));
    for (let i = 0; i < s.n; i++) {
        order[i] %= 4194304;
        const b = (leaves + Math.floor(i / LEAF)) * 6, o = order[i] * 9;
        for (let k = 0; k < 9; k++) { boxes[b + k % 3] = Math.min(boxes[b + k % 3], c[o + k]); boxes[b + 3 + k % 3] = Math.max(boxes[b + 3 + k % 3], c[o + k]); }
    }
    for (let i = leaves * 2 - 1; i > 1; i--) for (let k = 0; k < 3; k++) {
        const up = (i >> 1) * 6;
        boxes[up + k] = Math.min(boxes[up + k], boxes[i * 6 + k]);
        boxes[up + 3 + k] = Math.max(boxes[up + 3 + k], boxes[i * 6 + 3 + k]);
    }
    const off = (i: number, x: number, y: number, z: number) => {
        const b = i * 6, dx = Math.max(boxes[b] - x, x - boxes[b + 3], 0), dy = Math.max(boxes[b + 1] - y, y - boxes[b + 4], 0), dz = Math.max(boxes[b + 2] - z, z - boxes[b + 5], 0);
        return dx * dx + dy * dy + dz * dz;
    };
    return (x, y, z) => {
        let best = Infinity, first = -1, bv = 0, bw = 0;
        const look = (t: number) => {
            const o = t * 9;
            // Ericson, Real-Time Collision Detection, 5.1.5.
            const abx = c[o + 3] - c[o], aby = c[o + 4] - c[o + 1], abz = c[o + 5] - c[o + 2], acx = c[o + 6] - c[o], acy = c[o + 7] - c[o + 1], acz = c[o + 8] - c[o + 2];
            const apx = x - c[o], apy = y - c[o + 1], apz = z - c[o + 2];
            const d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
            const bpx = x - c[o + 3], bpy = y - c[o + 4], bpz = z - c[o + 5], d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz;
            const cpx = x - c[o + 6], cpy = y - c[o + 7], cpz = z - c[o + 8], d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz;
            const va = d3 * d6 - d5 * d4, vb = d5 * d2 - d1 * d6, vc = d1 * d4 - d3 * d2;
            let v: number, w: number;
            if (d1 <= 0 && d2 <= 0) { v = 0; w = 0; }
            else if (d3 >= 0 && d4 <= d3) { v = 1; w = 0; }
            else if (vc <= 0 && d1 >= 0 && d3 <= 0) { v = d1 / (d1 - d3); w = 0; }
            else if (d6 >= 0 && d5 <= d6) { v = 0; w = 1; }
            else if (vb <= 0 && d2 >= 0 && d6 <= 0) { v = 0; w = d2 / (d2 - d6); }
            else if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { w = (d4 - d3) / (d4 - d3 + (d5 - d6)); v = 1 - w; }
            else { const all = 1 / (va + vb + vc); v = vb * all; w = vc * all; }
            const px = c[o] + abx * v + acx * w, py = c[o + 1] + aby * v + acy * w, pz = c[o + 2] + abz * v + acz * w;
            const d = (px - x) * (px - x) + (py - y) * (py - y) + (pz - z) * (pz - z);
            if (d < best || (d === best && t < first)) { best = d; first = t; bv = v; bw = w; }
        };
        const waiting = [1];
        while (waiting.length > 0) {
            const i = waiting.pop()!;
            // A hair more, as a box's distance and a triangle's are rounded each its own way.
            if (off(i, x, y, z) > best * (1 + 1e-9)) continue;
            if (i >= leaves) { for (let k = (i - leaves) * LEAF; k < Math.min((i - leaves + 1) * LEAF, s.n); k++) look(order[k]); continue; }
            if (off(i * 2, x, y, z) < off(i * 2 + 1, x, y, z)) waiting.push(i * 2 + 1, i * 2);
            else waiting.push(i * 2, i * 2 + 1);
        }
        if (first < 0) return null;
        const o = first * 9, bu = 1 - bv - bw, mix = (of: Float64Array, k: number) => of[o + k] * bu + of[o + 3 + k] * bv + of[o + 6 + k] * bw;
        const nx = mix(n, 0), ny = mix(n, 1), nz = mix(n, 2), l = Math.sqrt(nx * nx + ny * ny + nz * nz);
        return { at: [mix(c, 0), mix(c, 1), mix(c, 2)], up: l > 1e-12 ? [nx / l, ny / l, nz / l] : [s.face[first * 3], s.face[first * 3 + 1], s.face[first * 3 + 2]] };
    };
}

/** Every third bit of ten. */
export function spread(v: number): number {
    let x = v & 1023;
    x = (x | (x << 16)) & 0x030000ff;
    x = (x | (x << 8)) & 0x0300f00f;
    x = (x | (x << 4)) & 0x030c30c3;
    return (x | (x << 2)) & 0x09249249;
}
