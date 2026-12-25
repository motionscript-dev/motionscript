// Where scattered copies stand. A function of the surface and the options alone, by sums, products and square roots, so that
// every seek and every machine agrees: a browser and a server run this very code.
//
// Copies come from points in space, not from the order of the surface's triangles. Seen along each axis, space has a lattice
// with a jittered point in every cell, and finer ones between; each point has a density from which on it is there. So more density
// only adds, a surface that moves a little carries its copies along, and two meshes of one shape get the same ones.

import {
    hash3D, MOST_SCATTERED, parseColor, turned3D,
    type BufferGeometry3D, type Color, type Matrix4, type ScatterMask3D, type ScatterPlan3D, type Vector3Input,
} from "@motionscript/core";

/** A thing as placing sees it: the box around it at its own size. */
export interface Footprint {
    min: readonly [number, number, number];
    max: readonly [number, number, number];
}

/** Copies of one thing: twelve numbers each (position, size, a quaternion, a linear colour, a rank), in cells of near ones. */
export interface CopySet {
    count: number;
    data: Float32Array;
    /** First and how many, then the box each cell's copies are inside. */
    cells: { first: number; count: number; min: readonly [number, number, number]; max: readonly [number, number, number] }[];
    /** Their mean size. */
    size: number;
}

export interface Scattered {
    /** By thing. */
    sets: CopySet[];
    count: number;
    /** What was asked for and could not be: how many copies that would have been, or that fewer fit than were counted. */
    over?: number;
    short?: number;
}

/** Gray values, 0 to 1, the first row at -z. */
export interface MaskPicture {
    width: number;
    height: number;
    at(x: number, y: number): number;
}

export interface SurfaceMesh {
    mesh: BufferGeometry3D;
    at: Matrix4 | null;
}

const TURN = 4294967296;
/** Cells of the widest lattice, in metres. */
const WIDEST = 1024;
/** Points looked at, at the most. */
const MOST_POINTS = 6_000_000;
/** Above this angle between two faces the edge they share is one to stay away from. */
const SHARP = 0.6;

// ─── Surfaces ───────────────────────────────────────────────────────────────

/** Triangles in the scatter's space: three corners and three normals each, and the way each faces. */
export interface Surface {
    n: number;
    corner: Float64Array;
    normal: Float64Array;
    face: Float64Array;
    area: number;
    min: [number, number, number];
    max: [number, number, number];
}

export function surfaceOf(meshes: readonly SurfaceMesh[], part = ""): Surface {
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
    return { n, corner, normal, face, area, min, max };
}

/** Pairs of numbers for each edge copies stay away from: its two ends. */
function edgesOf(s: Surface): Float64Array {
    const grain = Math.max(s.max[0] - s.min[0], s.max[1] - s.min[1], s.max[2] - s.min[2], 1e-9) * 1e-6;
    const ids = new Map<string, number>();
    const id = (at: number) => {
        const key = `${Math.round(s.corner[at] / grain)},${Math.round(s.corner[at + 1] / grain)},${Math.round(s.corner[at + 2] / grain)}`;
        let known = ids.get(key);
        if (known === undefined) ids.set(key, (known = ids.size));
        return known;
    };
    const edges = new Map<number, { a: number; b: number; face: number; sharp: boolean; faces: number }>();
    for (let t = 0; t < s.n; t++) {
        const corners = [0, 3, 6].map((k) => t * 9 + k), names = corners.map(id);
        for (let k = 0; k < 3; k++) {
            const a = names[k], b = names[(k + 1) % 3];
            if (a === b) continue;
            const key = Math.min(a, b) * 67108864 + Math.max(a, b), known = edges.get(key);
            if (!known) { edges.set(key, { a: corners[k], b: corners[(k + 1) % 3], face: t, sharp: false, faces: 1 }); continue; }
            known.faces++;
            const f = known.face * 3, g = t * 3;
            if (s.face[f] * s.face[g] + s.face[f + 1] * s.face[g + 1] + s.face[f + 2] * s.face[g + 2] < SHARP) known.sharp = true;
        }
    }
    const out: number[] = [];
    for (const e of edges.values()) if (e.faces === 1 || e.sharp) for (const at of [e.a, e.b]) out.push(s.corner[at], s.corner[at + 1], s.corner[at + 2]);
    return Float64Array.from(out);
}

/** Things by the cells of a grid they touch. */
class Grid {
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
function nearEdges(s: Surface, edge: number): (x: number, y: number, z: number) => boolean {
    const ends = edgesOf(s), long = ends.length / 6;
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

function distanceToSegment2(p: ArrayLike<number>, o: number, x: number, y: number, z: number): number {
    const dx = p[o + 3] - p[o], dy = p[o + 4] - p[o + 1], dz = p[o + 5] - p[o + 2];
    const l = dx * dx + dy * dy + dz * dz;
    const t = l > 0 ? Math.min(Math.max(((x - p[o]) * dx + (y - p[o + 1]) * dy + (z - p[o + 2]) * dz) / l, 0), 1) : 0;
    const ex = x - p[o] - dx * t, ey = y - p[o + 1] - dy * t, ez = z - p[o + 2] - dz * t;
    return ex * ex + ey * ey + ez * ez;
}

// ─── Masks ──────────────────────────────────────────────────────────────────

type Weight = (x: number, y: number, z: number) => number;

/** Not `Math.hypot`, which rounds as each engine likes. */
const length = (x: number, y: number, z: number) => Math.sqrt(x * x + y * y + z * z);
const clamp01 = (v: number) => Math.min(Math.max(v, 0), 1);
const smooth = (v: number) => { const t = clamp01(v); return t * t * (3 - 2 * t); };

/** A smooth noise with a hill or a hollow about every metre: evenly spread between 0 and 1, near enough. */
function noise(x: number, y: number, z: number, seed: number): number {
    const i = Math.floor(x), j = Math.floor(y), k = Math.floor(z), u = smooth(x - i), v = smooth(y - j), w = smooth(z - k);
    let sum = 0;
    for (let c = 0; c < 8; c++) {
        const a = c & 1, b = (c >> 1) & 1, d = c >> 2;
        sum += (a ? u : 1 - u) * (b ? v : 1 - v) * (d ? w : 1 - w) * (hash3D(i + a, j + b, k + d, seed) / TURN);
    }
    return smooth((sum - 0.12) / 0.76);
}

/** How much `d`, the way into a shape, is of all: half of `soft` lies to each side of its edge. */
const inside = (d: number, soft: number) => (soft > 0 ? smooth(d / soft + 0.5) : d >= 0 ? 1 : 0);
const both = (v: number | readonly [number, number]): readonly [number, number] => (typeof v === "number" ? [v, v] : v);

function weightOf(mask: ScatterMask3D, s: { min: readonly number[]; max: readonly number[] }, seed: number, picture: (mask: ScatterMask3D) => MaskPicture | null): Weight {
    const turned = (w: Weight): Weight => (mask.outside === true ? (x, y, z) => 1 - w(x, y, z) : w);
    if ("any" in mask) {
        const all = mask.any.map((m) => weightOf(m, s, seed, picture));
        return turned((x, y, z) => all.reduce((most, w) => Math.max(most, w(x, y, z)), 0));
    }
    if ("picture" in mask) {
        const of = picture(mask);
        if (!of) return () => 1;
        const [w, d] = mask.size !== undefined ? both(mask.size) : [s.max[0] - s.min[0], s.max[2] - s.min[2]];
        const [cx, cz] = mask.center ?? (mask.size !== undefined ? [0, 0] : [(s.min[0] + s.max[0]) / 2, (s.min[2] + s.max[2]) / 2]);
        return turned((x, _, z) => {
            const u = ((x - cx) / Math.max(w, 1e-9) + 0.5) * of.width - 0.5, v = ((z - cz) / Math.max(d, 1e-9) + 0.5) * of.height - 0.5;
            if (u < -0.5 || v < -0.5 || u > of.width - 0.5 || v > of.height - 0.5) return 0;
            const i = Math.floor(u), j = Math.floor(v), a = u - i, b = v - j;
            const at = (x: number, y: number) => of.at(Math.min(Math.max(x, 0), of.width - 1), Math.min(Math.max(y, 0), of.height - 1));
            return clamp01((at(i, j) * (1 - a) + at(i + 1, j) * a) * (1 - b) + (at(i, j + 1) * (1 - a) + at(i + 1, j + 1) * a) * b);
        });
    }
    if ("noise" in mask) {
        const { noise: across, amount = 0.5, soft = across * 0.1 } = mask, own = Math.trunc((mask.seed ?? 0) * 7919 + seed) ^ 0x51ed;
        const steep = Math.max(soft / across * 2, 1e-6);
        if (amount <= 0 || amount >= 1) return turned(() => (amount <= 0 ? 0 : 1));
        return turned((x, y, z) => smooth((amount - noise(x / across * 2, y / across * 2, z / across * 2, own)) / steep + 0.5));
    }
    const soft = mask.soft ?? 0;
    if ("circle" in mask) return turned((x, _, z) => inside(mask.radius - length(x - mask.circle[0], 0, z - mask.circle[1]), soft));
    if ("sphere" in mask) {
        const [a, b, c] = xyz(mask.sphere);
        return turned((x, y, z) => inside(mask.radius - length(x - a, y - b, z - c), soft));
    }
    if ("box" in mask) {
        const [w, d] = both(mask.size), [cx, cz] = mask.box;
        return turned((x, _, z) => inside(Math.min(w / 2 - Math.abs(x - cx), d / 2 - Math.abs(z - cz)), soft));
    }
    const line = Float64Array.from(mask.path.flatMap(([x, z]) => [x, 0, z]));
    return turned((x, _, z) => {
        let near = Infinity;
        for (let o = 0; o + 5 < line.length; o += 3) near = Math.min(near, distanceToSegment2(line, o, x, 0, z));
        return inside(mask.width / 2 - Math.sqrt(near), soft);
    });
}

function xyz(p: Vector3Input): [number, number, number] {
    if (typeof p === "number") return [p, p, p];
    if (Array.isArray(p)) return [p[0], p[1], p[2]];
    const { x, y, z } = p as { x: number; y: number; z: number };
    return [x, y, z];
}

/** Rows of digits or numbers as a picture. */
export function rowsPicture(rows: readonly (string | readonly number[])[]): MaskPicture {
    const all = rows.map((row) => (typeof row === "string" ? Array.from(row, (c) => Number(c) / 9) : row));
    return { width: Math.max(...all.map((r) => r.length)), height: all.length, at: (x, y) => { const row = all[y]; return row[Math.min(x, row.length - 1)]; } };
}

/** The cosine of an angle in degrees. */
const cosine = (degrees: number) => turned3D(degrees / 360)[0];

/** How much of what could stand at a point does: masks, clumps, heights and slopes. */
function allowed(plan: ScatterPlan3D, s: { min: readonly number[]; max: readonly number[] }, picture: (mask: ScatterMask3D) => MaskPicture | null): (x: number, y: number, z: number, up: number) => number {
    const masks = plan.masks.map((m) => weightOf(m, s, plan.seed, picture)), { slope, height, clumps } = plan;
    // The steepest has the least cosine; a hair more, as a level floor is at 0.
    const low = slope ? cosine(slope[1]) - 1e-9 : -2, high = slope ? cosine(slope[0]) + 1e-9 : 2;
    const tufts = Math.trunc(plan.seed) ^ 0x2c1b;
    return (x, y, z, up) => {
        if (up < low || up > high || (height && (y < height[0] || y > height[1]))) return 0;
        let w = 1;
        for (const mask of masks) { w *= mask(x, y, z); if (w <= 0) return 0; }
        if (clumps) w *= 1 - clumps.amount * (1 - smooth((noise(x / clumps.size, y / clumps.size, z / clumps.size, tufts) - 0.45) * 4));
        return w;
    };
}

// ─── Points over a surface ──────────────────────────────────────────────────

/** Points that may have a copy, by the density from which on they do. */
interface Points {
    n: number;
    /** x, y, z, then the way up there. */
    at: Float64Array;
    /** The density each appears at. */
    from: Float64Array;
    /** What all that is random about one comes from. */
    own: Uint32Array;
}

class Collected implements Points {
    n = 0;
    at = new Float64Array(6 * 1024);
    from = new Float64Array(1024);
    own = new Uint32Array(1024);
    add(x: number, y: number, z: number, a: number, b: number, c: number, from: number, own: number): void {
        if (this.n === this.from.length) {
            const at = new Float64Array(this.at.length * 2), f = new Float64Array(this.n * 2), o = new Uint32Array(this.n * 2);
            at.set(this.at); f.set(this.from); o.set(this.own);
            this.at = at; this.from = f; this.own = o;
        }
        const i = this.n * 6;
        this.at[i] = x; this.at[i + 1] = y; this.at[i + 2] = z; this.at[i + 3] = a; this.at[i + 4] = b; this.at[i + 5] = c;
        this.from[this.n] = from;
        this.own[this.n++] = own;
    }
}

/** How many points a square metre of lattices 0 to `k` has. */
const upTo = (k: number) => (k < 0 ? 0 : (4 ** (k + 1) - 1) / 3 / (WIDEST * WIDEST));

/** The points of the lattices a triangle is too small for to look at every cell of, by where they are. */
interface Coarse {
    u0: number; v0: number; side: number; across: number; down: number;
    starts: Uint32Array;
    points: Float64Array;
    own: Uint32Array;
}

/** Every point of `s` there is at a `density`, but for what `allow` keeps away. */
function pointsOn(s: Surface, density: number, seed: number, allow: (x: number, y: number, z: number, up: number) => number, near: ((x: number, y: number, z: number) => boolean) | null): Points {
    const out = new Collected();
    if (!(density > 0) || s.n === 0) return out;
    // A slope is seen narrower than it is, by up to the root of three, and needs as many more.
    const finest = density * 1.7320508075688774;
    let last = 0;
    while (upTo(last) < finest && last < 40) last++;
    // Lattices wider than a few triangles are gone through once, and not again for each.
    const typical = Math.sqrt(s.area / s.n) * 3;
    let first = 0;
    while (first <= last && WIDEST / 2 ** first > typical) first++;

    const point = (i: number, j: number, k: number, way: number): number => hash3D(i, j, k * 8 + way, seed);
    const each: (Coarse | null)[] = [null, null, null, null, null, null];
    const coarse = (way: number, U: number, V: number): Coarse => {
        const known = each[way];
        if (known) return known;
        const u0 = s.min[U], v0 = s.min[V], w = s.max[U] - u0, h = s.max[V] - v0;
        const us: number[] = [], own: number[] = [];
        for (let k = 0; k < first; k++) {
            const side = WIDEST / 2 ** k, below = upTo(k - 1), more = upTo(k) - below;
            for (let j = Math.floor(v0 / side); j <= Math.floor((v0 + h) / side); j++) for (let i = Math.floor(u0 / side); i <= Math.floor((u0 + w) / side); i++) {
                const a = point(i, j, k, way), b = hash3D(a, i, j, 11), c = hash3D(a, i, j, 13);
                const u = (i + b / TURN) * side, v = (j + c / TURN) * side;
                if (u < u0 || v < v0 || u > u0 + w || v > v0 + h) continue;
                us.push(u, v, below + more * (hash3D(a, i, j, 17) / TURN));
                own.push(a);
            }
        }
        const side = Math.max(typical, Math.sqrt(w * h / Math.max(own.length, 1)), Math.max(w, h) / 1024, 1e-9), across = Math.floor(w / side) + 1, down = Math.floor(h / side) + 1;
        const starts = new Uint32Array(across * down + 1), bin = own.map((_, i) => Math.floor((us[i * 3 + 1] - v0) / side) * across + Math.floor((us[i * 3] - u0) / side));
        for (const b of bin) starts[b + 1]++;
        for (let i = 0; i < across * down; i++) starts[i + 1] += starts[i];
        const next = starts.slice(), points = new Float64Array(us.length), names = new Uint32Array(own.length);
        bin.forEach((b, i) => { const to = next[b]++; points.set(us.slice(i * 3, i * 3 + 3), to * 3); names[to] = own[i]; });
        return (each[way] = { u0, v0, side, across, down, starts, points, own: names });
    };

    const { corner, normal, face } = s;
    for (let t = 0; t < s.n; t++) {
        const fx = Math.abs(face[t * 3]), fy = Math.abs(face[t * 3 + 1]), fz = Math.abs(face[t * 3 + 2]);
        const W = fy >= fx && fy >= fz ? 1 : fx >= fz ? 0 : 2, U = W === 0 ? 1 : 0, V = W === 2 ? 1 : 2;
        const along = face[t * 3 + W], cos = Math.abs(along), way = W * 2 + (along < 0 ? 1 : 0), o = t * 9;
        const au = corner[o + U], av = corner[o + V], bu = corner[o + 3 + U], bv = corner[o + 3 + V], cu = corner[o + 6 + U], cv = corner[o + 6 + V];
        const double = (bu - au) * (cv - av) - (bv - av) * (cu - au);
        if (double === 0) continue;
        const u0 = Math.min(au, bu, cu), u1 = Math.max(au, bu, cu), v0 = Math.min(av, bv, cv), v1 = Math.max(av, bv, cv);
        const most = density / cos;
        // On an edge two triangles share, a point is of one of them.
        const ccw = double > 0;
        const left = (pu: number, pv: number, qu: number, qv: number, u: number, v: number): boolean => {
            const swap = qu < pu || (qu === pu && qv < pv);
            const e = swap ? (pu - qu) * (v - qv) - (pv - qv) * (u - qu) : (qu - pu) * (v - pv) - (qv - pv) * (u - pu);
            return swap ? e < 0 : e >= 0;
        };
        const holds = (u: number, v: number) => (ccw
            ? left(au, av, bu, bv, u, v) && left(bu, bv, cu, cv, u, v) && left(cu, cv, au, av, u, v)
            : left(bu, bv, au, av, u, v) && left(au, av, cu, cv, u, v) && left(cu, cv, bu, bv, u, v));
        const take = (u: number, v: number, from: number, own: number) => {
            if (from >= most || !holds(u, v)) return;
            const wb = ((u - au) * (cv - av) - (v - av) * (cu - au)) / double, wc = ((bu - au) * (v - av) - (bv - av) * (u - au)) / double, wa = 1 - wb - wc;
            const x = corner[o] * wa + corner[o + 3] * wb + corner[o + 6] * wc, y = corner[o + 1] * wa + corner[o + 4] * wb + corner[o + 7] * wc, z = corner[o + 2] * wa + corner[o + 5] * wb + corner[o + 8] * wc;
            let nx = normal[o] * wa + normal[o + 3] * wb + normal[o + 6] * wc, ny = normal[o + 1] * wa + normal[o + 4] * wb + normal[o + 7] * wc, nz = normal[o + 2] * wa + normal[o + 5] * wb + normal[o + 8] * wc;
            const l = Math.sqrt(nx * nx + ny * ny + nz * nz);
            if (l > 1e-12) { nx /= l; ny /= l; nz /= l; } else { nx = face[t * 3]; ny = face[t * 3 + 1]; nz = face[t * 3 + 2]; }
            const weight = allow(x, y, z, ny), at = from * cos / weight;
            if (!(at < density) || near?.(x, y, z)) return;
            out.add(x, y, z, nx, ny, nz, at, own);
        };
        if (first > 0) {
            const c = coarse(way, U, V);
            const bin = (v: number, from: number, n: number) => Math.min(Math.max(Math.floor((v - from) / c.side), 0), n - 1);
            for (let j = bin(v0, c.v0, c.down); j <= bin(v1, c.v0, c.down); j++) {
                const row = j * c.across;
                for (let i = c.starts[row + bin(u0, c.u0, c.across)], end = c.starts[row + bin(u1, c.u0, c.across) + 1]; i < end; i++) take(c.points[i * 3], c.points[i * 3 + 1], c.points[i * 3 + 2], c.own[i]);
            }
        }
        for (let k = first; k <= last; k++) {
            const side = WIDEST / 2 ** k, below = upTo(k - 1), more = upTo(k) - below;
            if (below >= most) break;
            for (let j = Math.floor(v0 / side), jn = Math.floor(v1 / side); j <= jn; j++) for (let i = Math.floor(u0 / side), im = Math.floor(u1 / side); i <= im; i++) {
                const a = point(i, j, k, way), from = below + more * (hash3D(a, i, j, 17) / TURN);
                if (from >= most) continue;
                take((i + hash3D(a, i, j, 11) / TURN) * side, (j + hash3D(a, i, j, 13) / TURN) * side, from, a);
            }
        }
    }
    return out;
}

// ─── Copies ─────────────────────────────────────────────────────────────────

const random = (own: number, what: number) => hash3D(own, what, 101, 7) / TURN;
const SIZE = 1, TURNED = 2, LEAN = 3, LEANS = 4, COLOR = 5, SHADE = 6, RANK = 7, THING = 8, KEPT = 9;

/** Copies as they are found, thing by thing. */
class Copies {
    readonly things: { numbers: number[]; reach: number }[];
    constructor(private readonly plan: ScatterPlan3D, private readonly feet: readonly Footprint[], private readonly palettes = plan.things.map((t) => t.colors.map(linear))) {
        this.things = plan.things.map((_, i) => {
            const { min, max } = feet[i], x = Math.max(-min[0], max[0]), z = Math.max(-min[2], max[2]), y = max[1] - min[1];
            return { numbers: [], reach: Math.sqrt(x * x + y * y + z * z) };
        });
    }

    /** One of thing `i`, on a point, its own y up along `up` and its x along `ahead` where that is given. */
    add(i: number, own: number, x: number, y: number, z: number, up: readonly [number, number, number], ahead: readonly [number, number, number] | null, size: number): void {
        const t = this.plan.things[i];
        let q = ahead ? facing(ahead, up) : standing(up);
        if (t.tilt > 0) {
            const [c, s] = turned3D(random(own, LEAN)), [half, over] = turned3D(t.tilt * Math.sqrt(random(own, LEANS)) / 720);
            q = times(q, [c * over, 0, s * over, half]);
        }
        if (t.turn > 0) {
            const [c, s] = turned3D((random(own, TURNED) - 0.5) * t.turn / 720);
            q = times(q, [0, s, 0, c]);
        }
        const palette = this.palettes[i], tint = palette.length > 0 ? palette[Math.min(Math.floor(random(own, COLOR) * palette.length), palette.length - 1)] : WHITE;
        const r = random(own, SHADE) * 2 - 1, shade = r < 0 ? 1 / (1 - r * t.colorVariation) : 1 + r * t.colorVariation;
        this.things[i].numbers.push(
            x - up[0] * t.sink, y - up[1] * t.sink, z - up[2] * t.sink, size,
            q[0], q[1], q[2], q[3], tint[0] * shade, tint[1] * shade, tint[2] * shade, random(own, RANK),
        );
    }

    /** Which thing a point gets, by their shares. */
    pick(own: number): number {
        const { things } = this.plan;
        let all = 0;
        for (const t of things) all += t.share;
        let at = random(own, THING) * all;
        for (let i = 0; i < things.length; i++) { at -= things[i].share; if (at < 0) return i; }
        return things.length - 1;
    }

    size(i: number, own: number): number {
        const [from, to] = this.plan.things[i].size;
        return from + (to - from) * random(own, SIZE);
    }

    /** How far a copy of `i` reaches to its sides. */
    wide(i: number): number {
        const { min, max } = this.feet[i], x = Math.max(-min[0], max[0]), z = Math.max(-min[2], max[2]);
        return Math.max(x, z);
    }

    sets(): CopySet[] {
        return this.things.map(({ numbers, reach }) => inCells(Float32Array.from(numbers), reach));
    }
}

const WHITE = [1, 1, 1];
function linear(color: Color): readonly number[] {
    const [r, g, b] = typeof color === "string" ? parseColor(color) : (color as readonly number[]);
    // To a 65536th, as a power's last digits are each engine's own.
    return [r, g, b].map((c) => Math.round((c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4) * 65536) / 65536);
}

type Quat = readonly [number, number, number, number];
const times = (a: Quat, b: Quat): Quat => [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];

/** The shortest way from y to `up`. */
function standing(up: readonly [number, number, number]): Quat {
    const w = 1 + up[1];
    if (w < 1e-9) return [1, 0, 0, 0];
    const l = Math.sqrt(up[2] * up[2] + up[0] * up[0] + w * w);
    return [up[2] / l, 0, -up[0] / l, w / l];
}

/** x along `ahead`, as near as y along `up` lets it. */
function facing(ahead: readonly [number, number, number], up: readonly [number, number, number]): Quat {
    let zx = ahead[1] * up[2] - ahead[2] * up[1], zy = ahead[2] * up[0] - ahead[0] * up[2], zz = ahead[0] * up[1] - ahead[1] * up[0];
    const l = Math.sqrt(zx * zx + zy * zy + zz * zz);
    if (l < 1e-9) return standing(up);
    zx /= l; zy /= l; zz /= l;
    const xx = up[1] * zz - up[2] * zy, xy = up[2] * zx - up[0] * zz, xz = up[0] * zy - up[1] * zx;
    const trace = xx + up[1] + zz;
    let q: Quat;
    if (trace > 0) q = [up[2] - zy, zx - xz, xy - up[0], trace + 1];
    else if (xx > up[1] && xx > zz) q = [1 + xx - up[1] - zz, up[0] + xy, zx + xz, up[2] - zy];
    else if (up[1] > zz) q = [up[0] + xy, 1 + up[1] - xx - zz, zy + up[2], zx - xz];
    else q = [zx + xz, zy + up[2], 1 + zz - xx - up[1], xy - up[0]];
    const m = Math.sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]);
    return [q[0] / m, q[1] / m, q[2] / m, q[3] / m];
}

/** Every third bit of ten. */
function spread(v: number): number {
    let x = v & 1023;
    x = (x | (x << 16)) & 0x030000ff;
    x = (x | (x << 8)) & 0x0300f00f;
    x = (x | (x << 4)) & 0x030c30c3;
    return (x | (x << 2)) & 0x09249249;
}

/** Copies as near ones follow each other, in cells no view tells apart, by rank within each. */
function inCells(all: Float32Array, reach: number): CopySet {
    const n = all.length / 12, data = new Float32Array(all.length), cells: CopySet["cells"] = [];
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    let size = 0;
    for (let i = 0; i < n; i++) {
        size += all[i * 12 + 3];
        for (let k = 0; k < 3; k++) { const v = all[i * 12 + k]; if (v < min[k]) min[k] = v; if (v > max[k]) max[k] = v; }
    }
    const step = Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2], 1e-9) / 1023;
    const order = new Float64Array(n);
    for (let i = 0; i < n; i++) {
        const cell = (k: number) => spread(Math.floor((all[i * 12 + k] - min[k]) / step));
        order[i] = (cell(0) + cell(1) * 2 + cell(2) * 4) * 1048576 + i;
    }
    order.sort();
    const each = Math.max(64, Math.ceil(n / 256));
    for (let first = 0; first < n; first += each) {
        const ids = Array.from(order.subarray(first, first + each), (v) => v % 1048576);
        ids.sort((a, b) => all[a * 12 + 11] - all[b * 12 + 11] || a - b);
        const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
        ids.forEach((id, k) => {
            const o = id * 12, by = reach * all[o + 3];
            for (let c = 0; c < 12; c++) data[(first + k) * 12 + c] = all[o + c];
            for (let c = 0; c < 3; c++) { lo[c] = Math.min(lo[c], all[o + c] - by); hi[c] = Math.max(hi[c], all[o + c] + by); }
        });
        cells.push({ first, count: ids.length, min: lo as never, max: hi as never });
    }
    return { count: n, data, cells, size: n > 0 ? size / n : 1 };
}

/** Whether a copy fits between those there are, which it then joins. */
class Room {
    private readonly grid: Grid;
    private readonly taken: number[] = [];
    constructor(private readonly gap: number, private readonly widest: number) {
        this.grid = new Grid(Math.max(widest * 2 + gap, 1e-6));
    }
    take(x: number, y: number, z: number, wide: number): boolean {
        const { taken, gap } = this;
        const meets = (i: number) => {
            const dx = taken[i] - x, dy = taken[i + 1] - y, dz = taken[i + 2] - z, apart = Math.max(taken[i + 3] + wide + gap, 0);
            return dx * dx + dy * dy + dz * dz < apart * apart;
        };
        if (this.grid.some(x, y, z, Math.max(wide + this.widest + gap, 0), meets)) return false;
        this.grid.add(this.grid.cell(x), this.grid.cell(y), this.grid.cell(z), taken.length);
        taken.push(x, y, z, wide);
        return true;
    }
}

const toward = (n: readonly [number, number, number], upright: number): readonly [number, number, number] => {
    if (upright <= 0) return n;
    const x = n[0] * (1 - upright), y = n[1] * (1 - upright) + upright, z = n[2] * (1 - upright), l = Math.sqrt(x * x + y * y + z * z);
    return l > 1e-9 ? [x / l, y / l, z / l] : [0, 1, 0];
};

/** Where copies of things with these `feet` stand on `surface` (or along the plan's own line). */
export function place(plan: ScatterPlan3D, feet: readonly Footprint[], surface: Surface | null, picture: (mask: ScatterMask3D) => MaskPicture | null = () => null): Scattered {
    if (plan.things.length === 0) return { sets: [], count: 0 };
    return plan.along ? alongLine(plan, feet, surface, picture) : surface ? over(plan, feet, surface, picture) : { sets: new Copies(plan, feet).sets(), count: 0 };
}

function over(plan: ScatterPlan3D, feet: readonly Footprint[], surface: Surface, picture: (mask: ScatterMask3D) => MaskPicture | null): Scattered {
    const { count, spacing } = plan, seed = Math.trunc(plan.seed);
    const allow = allowed(plan, surface, picture), near = plan.edge > 0 ? nearEdges(surface, plan.edge) : null;
    const wanted = Math.min(count ?? Infinity, MOST_SCATTERED);
    const asked = plan.density ?? (surface.area > 0 ? Math.max(count!, 1) / surface.area * 1.25 : 0);
    const limit = surface.area > 0 ? MOST_POINTS / surface.area : 0;
    // Only as many points as it takes: the first are the same ones of any number.
    let room: Room | null = null, density = Math.min(asked, limit, MOST_SCATTERED * 1.2 / Math.max(surface.area, 1e-9)), copies!: Copies, taken = 0, before = -1;
    const most = count === undefined ? Math.min(asked, limit) : limit;
    for (;;) {
        copies = new Copies(plan, feet);
        const points = pointsOn(surface, density, seed, allow, near);
        if (points.n > 0 && points.n < wanted && density < most) {
            density = Math.min(density * Math.min(Math.max(wanted / points.n * 1.1, 1.2), 2), most);
            continue;
        }
        const order = Array.from({ length: points.n }, (_, i) => i).sort((a, b) => points.from[a] - points.from[b] || points.own[a] - points.own[b]);
        const widest = plan.things.reduce((most, t, i) => Math.max(most, copies.wide(i) * t.size[1]), 0);
        room = spacing === undefined ? null : new Room(spacing, widest);
        taken = 0;
        for (const p of order) {
            if (taken >= wanted) break;
            const o = p * 6, { at } = points, own = hash3D(points.own[p], seed, 3, 1), i = copies.pick(own), size = copies.size(i, own);
            if (room && !room.take(at[o], at[o + 1], at[o + 2], copies.wide(i) * size)) continue;
            copies.add(i, own, at[o], at[o + 1], at[o + 2], toward([at[o + 3], at[o + 4], at[o + 5]], plan.things[i].upright), null, size);
            taken++;
        }
        // So many of them, however little of the surface lets them stand: from more points, whose first are the same.
        if (taken >= wanted || density >= most || (room && points.n > 4 * wanted && taken <= before * 1.02) || points.n > 40 * wanted) break;
        if (points.n === 0 && density * surface.area > 1e5) break;
        before = taken;
        density = Math.min(density * 2, most);
    }
    const all = plan.density !== undefined ? plan.density * surface.area : count!;
    return {
        sets: copies.sets(),
        count: taken,
        ...((taken >= MOST_SCATTERED && all > MOST_SCATTERED) || (count === undefined && !room && density < asked) ? { over: all } : count !== undefined && taken < Math.floor(count) ? { short: Math.floor(count) } : {}),
    };
}

/** The point of `s` nearest to one, and the way up there. */
function nearest(s: Surface, x: number, y: number, z: number): { at: [number, number, number]; up: [number, number, number] } | null {
    let best = Infinity, found: ReturnType<typeof nearest> = null;
    const { corner: c, normal: n } = s;
    for (let t = 0; t < s.n; t++) {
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
        if (!(d < best)) continue;
        best = d;
        const u = 1 - v - w, nx = n[o] * u + n[o + 3] * v + n[o + 6] * w, ny = n[o + 1] * u + n[o + 4] * v + n[o + 7] * w, nz = n[o + 2] * u + n[o + 5] * v + n[o + 8] * w, l = Math.sqrt(nx * nx + ny * ny + nz * nz);
        found = { at: [px, py, pz], up: l > 1e-12 ? [nx / l, ny / l, nz / l] : [s.face[t * 3], s.face[t * 3 + 1], s.face[t * 3 + 2]] };
    }
    return found;
}

function alongLine(plan: ScatterPlan3D, feet: readonly Footprint[], surface: Surface | null, picture: (mask: ScatterMask3D) => MaskPicture | null): Scattered {
    const line = plan.along!, seed = Math.trunc(plan.seed), copies = new Copies(plan, feet);
    const lengths = [0];
    for (let i = 1; i < line.length; i++) {
        const [a, b] = [line[i - 1], line[i]];
        lengths.push(lengths[i - 1] + length(b[0] - a[0], b[1] - a[1], b[2] - a[2]));
    }
    const long = lengths[lengths.length - 1];
    const box = surface ?? {
        min: [0, 1, 2].map((k) => Math.min(...line.map((p) => p[k]))),
        max: [0, 1, 2].map((k) => Math.max(...line.map((p) => p[k]))),
    };
    const allow = allowed(plan, box, picture), near = surface && plan.edge > 0 ? nearEdges(surface, plan.edge) : null;
    let taken = 0, k = 0;
    const put = (s: number, own: number, i: number, size: number, shift: number): void => {
        while (k > 0 && lengths[k] > s) k--;
        while (k < line.length - 2 && lengths[k + 1] < s) k++;
        const a = line[k], b = line[Math.min(k + 1, line.length - 1)], span = lengths[k + 1] - lengths[k];
        const t = span > 0 ? (s - lengths[k]) / span : 0, way = [0, 1, 2].map((c) => (span > 0 ? (b[c] - a[c]) / span : c === 0 ? 1 : 0)) as [number, number, number];
        let at: [number, number, number] = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t], up: readonly [number, number, number] = [0, 1, 0];
        if (surface) ({ at, up } = nearest(surface, ...at) ?? { at, up: [0, 1, 0] });
        if (random(own, KEPT) >= allow(at[0], at[1], at[2], up[1]) || near?.(...at)) return;
        up = toward(up, plan.things[i].upright);
        // Across the line rather than up it, where it climbs.
        copies.add(i, own, at[0] + way[0] * shift, at[1] + way[1] * shift, at[2] + way[2] * shift, up, way, size);
        taken++;
    };
    const closed = line.length > 2 && lengths.length > 2 && [0, 1, 2].every((c) => line[0][c] === line[line.length - 1][c]);
    const asked = plan.every !== undefined ? Math.floor(long / plan.every + 1e-9) + (closed ? 0 : 1) : plan.count !== undefined ? Math.floor(plan.count) : undefined;
    if (asked !== undefined) {
        const n = Math.min(asked, MOST_SCATTERED, plan.every !== undefined && plan.count !== undefined ? plan.count : Infinity);
        const step = plan.every ?? (n > 1 ? long / (closed ? n : n - 1) : 0);
        for (let j = 0; j < n; j++) {
            const own = hash3D(j, seed, 29, 3), i = copies.pick(own);
            put(plan.every === undefined && n === 1 ? long / 2 : j * step, own, i, copies.size(i, own), 0);
        }
        return { sets: copies.sets(), count: taken, ...(asked > MOST_SCATTERED && { over: asked }) };
    }
    // Side by side, each as wide as it is.
    let s = 0, j = 0;
    for (; j < MOST_SCATTERED; j++) {
        const own = hash3D(j, seed, 29, 3), i = copies.pick(own), size = copies.size(i, own), { min, max } = feet[i], wide = (max[0] - min[0]) * size;
        if (s + wide > long * (1 + 1e-9)) break;
        put(s + wide / 2, own, i, size, -(min[0] + max[0]) / 2 * size);
        const next = wide + (plan.spacing ?? 0);
        if (!(next > 0)) break;
        s += next;
    }
    return { sets: copies.sets(), count: taken };
}
