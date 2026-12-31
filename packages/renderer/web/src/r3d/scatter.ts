// Where scattered copies stand. A function of the surface and the options alone, by sums, products and square roots, so that
// every seek and every machine agrees: a browser and a server run this very code.
//
// Copies come from points in space, not from the order of the surface's triangles. Seen along each axis, space has a lattice
// with a jittered point in every cell, and finer ones between; each point has a density from which on it is there. So more density
// only adds, a surface that moves a little carries its copies along, and two meshes of one shape get the same ones.

import {
    hash3D, MOST_SCATTERED, nearestOn, parseColor, spread, turned3D, upIn,
    type Color, type Matrix4, type ScatterMask3D, type ScatterPlan3D, type Surface, type Vector3Input,
} from "@motionscript/core";
import { distanceToSegment2, Grid, nearEdges } from "./scatter-surface";

/** A thing as placing sees it: the box around it at its own size. */
export interface Footprint {
    min: readonly [number, number, number];
    max: readonly [number, number, number];
    /** How far it is from its middle to its farthest side: its box's corner if it isn't given. */
    wide?: number;
    /** Points that reach as far as any of it in all ways, or nearly: the box's corners if they aren't given. */
    points?: Float32Array;
}

/** Copies of one thing: twelve numbers each (position, size, a quaternion, a linear colour, a rank), in cells of near ones. */
export interface CopySet {
    count: number;
    data: Float32Array;
    /** First and how many, then the box each cell's copies are inside. */
    cells: { first: number; count: number; min: readonly [number, number, number]; max: readonly [number, number, number] }[];
    /** The box around them all as they stand, without the room the cells' have. */
    min: readonly [number, number, number];
    max: readonly [number, number, number];
    /** Their mean size. */
    size: number;
}

export interface Scattered {
    /** By thing. */
    sets: CopySet[];
    count: number;
    /** What was asked for and could not be: how many copies that would have been, that fewer fit than were counted, or that hardly any find room. */
    over?: number;
    short?: number;
    crowded?: number;
    /** The surface has no area. */
    bare?: boolean;
}

/** Gray values, 0 to 1, the first row at -z. */
export interface MaskPicture {
    width: number;
    height: number;
    at(x: number, y: number): number;
}

/** What a `near` mask measures to, in the surface's space. */
export interface NearTo {
    /** Another one where it is another thing or elsewhere. */
    readonly key: string;
    /** How far a point is from the outside of it, below 0 inside; no more than `reach` is told. */
    far(x: number, y: number, z: number, reach: number): number;
}

/** What masks read beside their own numbers. */
export interface MaskReading {
    picture(mask: ScatterMask3D): MaskPicture | null;
    near(mask: ScatterMask3D): NearTo | null;
}

const NOTHING_READ: MaskReading = { picture: () => null, near: () => null };

const TURN = 4294967296;
/** Cells of the widest lattice, in metres. */
const WIDEST = 1024;
/** Points looked at, at the most. */
const MOST_POINTS = 6_000_000;

// ─── Masks ──────────────────────────────────────────────────────────────────

/** How much of what could stand at a point does: where that is around the scatter, and where on the surface. */
type Weight = (x: number, y: number, z: number, a: number, b: number, c: number) => number;
/** Whether that is 0 (-1) or 1 (1) all over a ball, as far as is known (0). */
type Known = (x: number, y: number, z: number, r: number, a: number, b: number, c: number) => number;
interface Mask { weight: Weight; known: Known | null }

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

function maskOf(mask: ScatterMask3D, extent: () => { min: readonly number[]; max: readonly number[] }, seed: number, read: MaskReading): Mask {
    const turned = ({ weight, known }: Mask): Mask => (mask.outside === true ? { weight: (x, y, z, a, b, c) => 1 - weight(x, y, z, a, b, c), known: known && ((...ball) => -known(...ball)) } : { weight, known });
    if ("any" in mask) {
        const all = mask.any.map((m) => maskOf(m, extent, seed, read)), known = all.map((m) => m.known).filter((k) => k !== null);
        return turned({
            weight: (x, y, z, a, b, c) => all.reduce((most, m) => Math.max(most, m.weight(x, y, z, a, b, c)), 0),
            known: known.length < all.length ? null : (...ball) => known.reduce((most, k) => Math.max(most, k(...ball)), -1),
        });
    }
    if ("picture" in mask) {
        const of = read.picture(mask);
        if (!of) return { weight: () => 1, known: () => 1 };
        const s = mask.size === undefined ? extent() : { min: [0, 0, 0], max: [0, 0, 0] };
        const [w, d] = mask.size !== undefined ? both(mask.size) : [s.max[0] - s.min[0], s.max[2] - s.min[2]];
        const [cx, cz] = mask.center ?? [(s.min[0] + s.max[0]) / 2, (s.min[2] + s.max[2]) / 2];
        const weight: Weight = (x, _, z) => {
            const u = ((x - cx) / Math.max(w, 1e-9) + 0.5) * of.width - 0.5, v = ((z - cz) / Math.max(d, 1e-9) + 0.5) * of.height - 0.5;
            if (u < -0.5 || v < -0.5 || u > of.width - 0.5 || v > of.height - 0.5) return 0;
            const i = Math.floor(u), j = Math.floor(v), a = u - i, b = v - j;
            const at = (x: number, y: number) => of.at(Math.min(Math.max(x, 0), of.width - 1), Math.min(Math.max(y, 0), of.height - 1));
            return clamp01((at(i, j) * (1 - a) + at(i + 1, j) * a) * (1 - b) + (at(i, j + 1) * (1 - a) + at(i + 1, j + 1) * a) * b);
        };
        return turned({ weight, known: (x, _, z, r) => (Math.max(Math.abs(x - cx) - w / 2, Math.abs(z - cz) - d / 2) > r + 1e-9 ? -1 : 0) });
    }
    if ("noise" in mask) {
        const { noise: across, amount = 0.5, soft = across * 0.1 } = mask, own = Math.trunc((mask.seed ?? 0) * 7919 + seed) ^ 0x51ed;
        const steep = Math.max(soft / across * 2, 1e-6), all = amount <= 0 ? 0 : 1;
        if (amount <= 0 || amount >= 1) return turned({ weight: () => all, known: () => all * 2 - 1 });
        // On the surface, which it moves with.
        return turned({ weight: (_x, _y, _z, a, b, c) => smooth((amount - noise(a / across * 2, b / across * 2, c / across * 2, own)) / steep + 0.5), known: null });
    }
    const soft = mask.soft ?? 0;
    if ("near" in mask) {
        const { radius } = mask, of = read.near(mask);
        if (!of) return turned({ weight: () => 0, known: () => -1 });
        return turned({
            weight: (_x, _y, _z, a, b, c) => inside(radius - of.far(a, b, c, radius + soft / 2 + 1e-9), soft),
            known: (_x, _y, _z, r, a, b, c) => { const by = r + soft / 2 + 1e-9, d = radius - of.far(a, b, c, radius + by * (1 + 1e-9)); return d > by ? 1 : d < -by ? -1 : 0; },
        });
    }
    // `into`: how far in a point is, which no two points differ by more in than they are apart.
    const shape = (into: (x: number, y: number, z: number) => number) => turned({
        weight: (x, y, z) => inside(into(x, y, z), soft),
        known: (x, y, z, r) => { const d = into(x, y, z), by = r + soft / 2 + 1e-9; return d > by ? 1 : d < -by ? -1 : 0; },
    });
    if ("circle" in mask) return shape((x, _, z) => mask.radius - length(x - mask.circle[0], 0, z - mask.circle[1]));
    if ("sphere" in mask) {
        const [a, b, c] = xyz(mask.sphere);
        return shape((x, y, z) => mask.radius - length(x - a, y - b, z - c));
    }
    if ("box" in mask) {
        const [w, d] = both(mask.size), [cx, cz] = mask.box;
        return shape((x, _, z) => Math.min(w / 2 - Math.abs(x - cx), d / 2 - Math.abs(z - cz)));
    }
    const line = Float64Array.from(mask.path.flatMap(([x, z]) => [x, 0, z]));
    return shape((x, _, z) => {
        let near = Infinity;
        for (let o = 0; o + 5 < line.length; o += 3) near = Math.min(near, distanceToSegment2(line, o, x, 0, z));
        return mask.width / 2 - Math.sqrt(near);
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

/** What a plan says of where copies stand, asked in the surface's space. */
interface Allowed {
    /** How much of what could stand at a point does, by the way the surface faces there: masks, clumps, heights and slopes. */
    at(x: number, y: number, z: number, nx: number, ny: number, nz: number): number;
    /** Whether surely nothing stands within `r` of a point; `null` where masks and heights keep nothing away. */
    none: ((x: number, y: number, z: number, r: number) => boolean) | null;
}

function allowed(plan: ScatterPlan3D, frame: Matrix4 | null, extent: () => { min: readonly number[]; max: readonly number[] }, read: MaskReading): Allowed {
    const masks = plan.masks.map((m) => maskOf(m, extent, plan.seed, read)), { slope, height, clumps } = plan;
    // The steepest has the least cosine; a hair more, as a level floor is at 0.
    const low = slope ? cosine(slope[1]) - 1e-9 : -2, high = slope ? cosine(slope[0]) + 1e-9 : 2;
    const tufts = Math.trunc(plan.seed) ^ 0x2c1b, [ux, uy, uz] = upIn(frame), f = frame ?? [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const known = masks.map((m) => m.known).filter((k) => k !== null);
    return {
        at: (x, y, z, nx, ny, nz) => {
            const up = nx * ux + ny * uy + nz * uz;
            if (up < low || up > high) return 0;
            let w = 1;
            if (height || masks.length > 0) {
                const px = f[0] * x + f[4] * y + f[8] * z + f[12], py = f[1] * x + f[5] * y + f[9] * z + f[13], pz = f[2] * x + f[6] * y + f[10] * z + f[14];
                if (height && (py < height[0] || py > height[1])) return 0;
                for (const { weight } of masks) { w *= weight(px, py, pz, x, y, z); if (w <= 0) return 0; }
            }
            if (clumps) w *= 1 - clumps.amount * (1 - smooth((noise(x / clumps.size, y / clumps.size, z / clumps.size, tufts) - 0.45) * 4));
            return w;
        },
        none: height || known.length > 0 ? (x, y, z, r) => {
            const px = f[0] * x + f[4] * y + f[8] * z + f[12], py = f[1] * x + f[5] * y + f[9] * z + f[13], pz = f[2] * x + f[6] * y + f[10] * z + f[14];
            return (height !== undefined && (py + r < height[0] || py - r > height[1])) || known.some((k) => k(px, py, pz, r, x, y, z) < 0);
        } : null,
    };
}

/** The box around a surface, around the scatter. */
function extentOf({ frame, corner: c }: Pick<Surface, "frame" | "corner">): { min: readonly number[]; max: readonly number[] } {
    const f = frame ?? [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (let o = 0; o < c.length; o += 3) for (let k = 0; k < 3; k++) {
        const v = f[k] * c[o] + f[4 + k] * c[o + 1] + f[8 + k] * c[o + 2] + f[12 + k];
        if (v < min[k]) min[k] = v;
        if (v > max[k]) max[k] = v;
    }
    return { min, max };
}

/** How much of the surface has points `none` doesn't keep away, a little too much rather than too little: what is large against that is looked at by its parts. */
function reached(s: Surface, none: NonNullable<Allowed["none"]>): number {
    let area = 0;
    let parts: { p: number[]; area: number }[] = [];
    const see = (p: number[], of: number) => {
        const x = (p[0] + p[3] + p[6]) / 3, y = (p[1] + p[4] + p[7]) / 3, z = (p[2] + p[5] + p[8]) / 3;
        const r = Math.max(length(p[0] - x, p[1] - y, p[2] - z), length(p[3] - x, p[4] - y, p[5] - z), length(p[6] - x, p[7] - y, p[8] - z));
        if (none(x, y, z, r)) return;
        parts.push({ p, area: of });
        area += of;
    };
    for (let t = 0; t < s.n; t++) {
        const p = Array.from(s.corner.subarray(t * 9, t * 9 + 9)), x = (p[4] - p[1]) * (p[8] - p[2]) - (p[5] - p[2]) * (p[7] - p[1]), y = (p[5] - p[2]) * (p[6] - p[0]) - (p[3] - p[0]) * (p[8] - p[2]), z = (p[3] - p[0]) * (p[7] - p[1]) - (p[4] - p[1]) * (p[6] - p[0]);
        see(p, length(x, y, z) / 2);
    }
    for (let round = 0; round < 32; round++) {
        const most = area / 512, now = parts;
        if (!now.some((t) => t.area > most) || now.length > s.n + 8192) break;
        parts = [];
        area = 0;
        for (const { p, area: of } of now) {
            if (of <= most) { parts.push({ p, area: of }); area += of; continue; }
            const m = [0, 1, 2].map((k) => [0, 1, 2].map((c) => (p[k * 3 + c] + p[(k + 1) % 3 * 3 + c]) / 2)), [a, b, c] = [p.slice(0, 3), p.slice(3, 6), p.slice(6, 9)];
            for (const q of [[a, m[0], m[2]], [m[0], b, m[1]], [m[2], m[1], c], m]) see(q.flat(), of / 4);
        }
    }
    return area;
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
function pointsOn(s: Surface, density: number, seed: number, allow: Allowed, near: ((x: number, y: number, z: number) => boolean) | null): Points {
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

    const { corner, normal, face } = s, { none } = allow;
    // The triangle looked at, seen along `W`: its corners there, twice its area, and how the surface goes through a point of it.
    let o = 0, W = 0, U = 0, V = 0, way = 0, cos = 1, au = 0, av = 0, bu = 0, bv = 0, cu = 0, cv = 0, double = 0, most = 0, du = 0, dv = 0;
    // On an edge two triangles share, a point is of one of them.
    const left = (pu: number, pv: number, qu: number, qv: number, u: number, v: number): boolean => {
        const swap = qu < pu || (qu === pu && qv < pv);
        const e = swap ? (pu - qu) * (v - qv) - (pv - qv) * (u - qu) : (qu - pu) * (v - pv) - (qv - pv) * (u - pu);
        return swap ? e < 0 : e >= 0;
    };
    const holds = (u: number, v: number) => (double > 0
        ? left(au, av, bu, bv, u, v) && left(bu, bv, cu, cv, u, v) && left(cu, cv, au, av, u, v)
        : left(bu, bv, au, av, u, v) && left(au, av, cu, cv, u, v) && left(cu, cv, bu, bv, u, v));
    const take = (u: number, v: number, from: number, own: number) => {
        if (from >= most || !holds(u, v)) return;
        const wb = ((u - au) * (cv - av) - (v - av) * (cu - au)) / double, wc = ((bu - au) * (v - av) - (bv - av) * (u - au)) / double, wa = 1 - wb - wc;
        const x = corner[o] * wa + corner[o + 3] * wb + corner[o + 6] * wc, y = corner[o + 1] * wa + corner[o + 4] * wb + corner[o + 7] * wc, z = corner[o + 2] * wa + corner[o + 5] * wb + corner[o + 8] * wc;
        let nx = normal[o] * wa + normal[o + 3] * wb + normal[o + 6] * wc, ny = normal[o + 1] * wa + normal[o + 4] * wb + normal[o + 7] * wc, nz = normal[o + 2] * wa + normal[o + 5] * wb + normal[o + 8] * wc;
        const l = Math.sqrt(nx * nx + ny * ny + nz * nz);
        if (l > 1e-12) { nx /= l; ny /= l; nz /= l; } else { nx = face[o / 3]; ny = face[o / 3 + 1]; nz = face[o / 3 + 2]; }
        const weight = allow.at(x, y, z, nx, ny, nz), at = from * cos / weight;
        if (!(at < density) || near?.(x, y, z)) return;
        out.add(x, y, z, nx, ny, nz, at, own);
    };
    // Whether nothing stands on so much of the triangle's plane around a point.
    const bare = none && ((u: number, v: number, r: number) => {
        const w = corner[o + W] + (u - au) * du + (v - av) * dv;
        return none(W === 0 ? w : u, W === 1 ? w : W === 0 ? u : v, W === 2 ? w : v, r / cos);
    });
    // Whether a rectangle lies beyond one of the triangle's sides.
    const past = (pu: number, pv: number, qu: number, qv: number, u: number, v: number, w: number, h: number) => {
        const eu = qu - pu, ev = qv - pv, e = eu * (v - pv) - ev * (u - pu);
        return (double > 0 ? e : -e) < -(Math.abs(eu) * h + Math.abs(ev) * w) * (1 + 1e-9);
    };
    let level = 0, side = 1, below = 0, more = 0;
    // Cells by halves, without those that lie beside the triangle or where nothing stands.
    const cells = (i0: number, i1: number, j0: number, j1: number): void => {
        const across = i1 - i0 + 1, down = j1 - j0 + 1;
        if (across * down <= 16) {
            for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
                const a = point(i, j, level, way), from = below + more * (hash3D(a, i, j, 17) / TURN);
                if (from < most) take((i + hash3D(a, i, j, 11) / TURN) * side, (j + hash3D(a, i, j, 13) / TURN) * side, from, a);
            }
            return;
        }
        const u = (i0 + i1 + 1) / 2 * side, v = (j0 + j1 + 1) / 2 * side, w = across / 2 * side, h = down / 2 * side;
        if (past(au, av, bu, bv, u, v, w, h) || past(bu, bv, cu, cv, u, v, w, h) || past(cu, cv, au, av, u, v, w, h) || bare?.(u, v, length(w, h, 0))) return;
        if (across >= down) { const at = (i0 + i1) >> 1; cells(i0, at, j0, j1); cells(at + 1, i1, j0, j1); }
        else { const at = (j0 + j1) >> 1; cells(i0, i1, j0, at); cells(i0, i1, at + 1, j1); }
    };
    for (let t = 0; t < s.n; t++) {
        const fx = Math.abs(face[t * 3]), fy = Math.abs(face[t * 3 + 1]), fz = Math.abs(face[t * 3 + 2]);
        W = fy >= fx && fy >= fz ? 1 : fx >= fz ? 0 : 2; U = W === 0 ? 1 : 0; V = W === 2 ? 1 : 2;
        const along = face[t * 3 + W];
        cos = Math.abs(along); way = W * 2 + (along < 0 ? 1 : 0); o = t * 9;
        au = corner[o + U]; av = corner[o + V]; bu = corner[o + 3 + U]; bv = corner[o + 3 + V]; cu = corner[o + 6 + U]; cv = corner[o + 6 + V];
        double = (bu - au) * (cv - av) - (bv - av) * (cu - au);
        if (double === 0) continue;
        most = density / cos; du = -face[t * 3 + U] / along; dv = -face[t * 3 + V] / along;
        const u0 = Math.min(au, bu, cu), u1 = Math.max(au, bu, cu), v0 = Math.min(av, bv, cv), v1 = Math.max(av, bv, cv);
        if (bare?.((u0 + u1) / 2, (v0 + v1) / 2, length(u1 - u0, v1 - v0, 0) / 2)) continue;
        if (first > 0) {
            const c = coarse(way, U, V);
            const bin = (v: number, from: number, n: number) => Math.min(Math.max(Math.floor((v - from) / c.side), 0), n - 1);
            for (let j = bin(v0, c.v0, c.down); j <= bin(v1, c.v0, c.down); j++) {
                const row = j * c.across;
                for (let i = c.starts[row + bin(u0, c.u0, c.across)], end = c.starts[row + bin(u1, c.u0, c.across) + 1]; i < end; i++) take(c.points[i * 3], c.points[i * 3 + 1], c.points[i * 3 + 2], c.own[i]);
            }
        }
        for (level = first; level <= last; level++) {
            side = WIDEST / 2 ** level; below = upTo(level - 1); more = upTo(level) - below;
            if (below >= most) break;
            cells(Math.floor(u0 / side), Math.floor(u1 / side), Math.floor(v0 / side), Math.floor(v1 / side));
        }
    }
    return out;
}

// ─── Copies ─────────────────────────────────────────────────────────────────

const random = (own: number, what: number) => hash3D(own, what, 101, 7) / TURN;
type Vec = readonly [number, number, number];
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
    add(i: number, own: number, x: number, y: number, z: number, up: Vec, ahead: Vec | null, size: number): void {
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

    /** How far a copy of `i` reaches to its sides, whichever way it is turned. */
    wide(i: number): number {
        const { min, max, wide } = this.feet[i], x = Math.max(-min[0], max[0]), z = Math.max(-min[2], max[2]);
        return wide ?? Math.sqrt(x * x + z * z);
    }

    high(i: number): number {
        return this.feet[i].max[1] - this.feet[i].min[1];
    }

    sets(): CopySet[] {
        return this.things.map(({ numbers, reach }, i) => {
            const data = Float32Array.from(numbers);
            return { ...inCells(data, reach), ...around(data, this.feet[i], reach) };
        });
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
function standing(up: Vec): Quat {
    const w = 1 + up[1];
    if (w < 1e-9) return [1, 0, 0, 0];
    const l = Math.sqrt(up[2] * up[2] + up[0] * up[0] + w * w);
    return [up[2] / l, 0, -up[0] / l, w / l];
}

/** x along `ahead`, as near as y along `up` lets it. */
function facing(ahead: Vec, up: Vec): Quat {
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

/** The box around copies of what has this foot, each as it stands. */
function around(all: Float32Array, foot: Footprint, reach: number): { min: Vec; max: Vec } {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity], { min, max } = foot;
    const points = foot.points ?? Float32Array.from([0, 1, 2, 3, 4, 5, 6, 7].flatMap((c) => [c & 1 ? max[0] : min[0], c & 2 ? max[1] : min[1], c & 4 ? max[2] : min[2]]));
    for (let o = 0; o < all.length; o += 12) {
        const size = all[o + 3], by = reach * size;
        let further = false;
        for (let k = 0; k < 3; k++) if (all[o + k] - by < lo[k] || all[o + k] + by > hi[k]) further = true;
        if (!further) continue;
        const x = all[o + 4], y = all[o + 5], z = all[o + 6], w = all[o + 7];
        for (let p = 0; p < points.length; p += 3) {
            const a = points[p] * size, b = (points[p + 1] - min[1]) * size, c = points[p + 2] * size;
            const tx = 2 * (y * c - z * b), ty = 2 * (z * a - x * c), tz = 2 * (x * b - y * a);
            const at = [all[o] + a + w * tx + y * tz - z * ty, all[o + 1] + b + w * ty + z * tx - x * tz, all[o + 2] + c + w * tz + x * ty - y * tx];
            for (let k = 0; k < 3; k++) { if (at[k] < lo[k]) lo[k] = at[k]; if (at[k] > hi[k]) hi[k] = at[k]; }
        }
    }
    return { min: lo as never, max: hi as never };
}

/** Copies as near ones follow each other, in cells no view tells apart, by rank within each. */
function inCells(all: Float32Array, reach: number): Omit<CopySet, "min" | "max"> {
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

/**
 * Whether a copy fits between those there are, which it then joins: as balls where both stand as the surface does, and else as
 * what goes up around the way they stand, as crowns on a slope meet that are farther apart along it.
 */
class Room {
    private readonly grid: Grid;
    private readonly taken: number[] = [];
    private readonly reach: number;
    /** Two ways across `up`, by which to look for others where all stand along it. */
    private readonly across: readonly [Vec, Vec] | null;
    constructor(private readonly gap: number, widest: number, highest: number, uprights: readonly number[], up: Vec) {
        const wide = Math.max(widest * 2 + gap, 0), high = highest + Math.max(gap, 0);
        const straight = uprights.every((u) => u >= 1);
        this.reach = straight || uprights.every((u) => u <= 0) ? wide : Math.sqrt(wide * wide + high * high);
        const [x, y, z] = up, l = Math.sqrt(Math.abs(y) > 0.5 ? x * x + y * y : x * x + z * z);
        const one: Vec = Math.abs(y) > 0.5 ? [y / l, -x / l, 0] : [z / l, 0, -x / l];
        this.across = straight ? [one, [one[1] * z - one[2] * y, one[2] * x - one[0] * z, one[0] * y - one[1] * x]] : null;
        this.grid = new Grid(Math.max(this.reach, 1e-6));
    }
    take(x: number, y: number, z: number, up: Vec, upright: boolean, wide: number, high: number): boolean {
        const { taken, gap, across, grid } = this;
        const meets = (i: number) => {
            const dx = x - taken[i], dy = y - taken[i + 1], dz = z - taken[i + 2], apart = Math.max(taken[i + 6] + wide + gap, 0), far2 = dx * dx + dy * dy + dz * dz;
            if (!upright && taken[i + 8] === 0) return far2 < apart * apart;
            const ux = up[0] + taken[i + 3], uy = up[1] + taken[i + 4], uz = up[2] + taken[i + 5], l = Math.sqrt(ux * ux + uy * uy + uz * uz);
            if (l < 0.1) return far2 < apart * apart;
            const over = (dx * ux + dy * uy + dz * uz) / l;
            return far2 - over * over < apart * apart && Math.abs(over) <= (over > 0 ? taken[i + 7] : high) + Math.max(gap, 0);
        };
        const [a, b, c] = across ? [x * across[0][0] + y * across[0][1] + z * across[0][2], x * across[1][0] + y * across[1][1] + z * across[1][2], 0] : [x, y, z];
        if (grid.some(a, b, c, this.reach, meets)) return false;
        grid.add(grid.cell(a), grid.cell(b), grid.cell(c), taken.length);
        taken.push(x, y, z, up[0], up[1], up[2], wide, high, upright ? 1 : 0);
        return true;
    }
}

/** Between the way the surface faces and straight up. */
const toward = (n: Vec, upright: number, up: Vec): Vec => {
    if (upright <= 0) return n;
    const x = n[0] * (1 - upright) + up[0] * upright, y = n[1] * (1 - upright) + up[1] * upright, z = n[2] * (1 - upright) + up[2] * upright, l = Math.sqrt(x * x + y * y + z * z);
    return l > 1e-9 ? [x / l, y / l, z / l] : up;
};

/** Where copies of things with these `feet` stand on `surface` (or along the plan's own line), in the space it is in. `frame` is where the line's own is, where there is no surface. */
export function place(plan: ScatterPlan3D, feet: readonly Footprint[], surface: Surface | null, read: MaskReading = NOTHING_READ, frame: Matrix4 | null = null): Scattered {
    if (plan.things.length === 0) return { sets: [], count: 0 };
    if (plan.along) return alongLine(plan, feet, surface, read, surface?.frame ?? frame);
    if (surface && surface.n > 0) return over(plan, feet, surface, read);
    return { sets: new Copies(plan, feet).sets(), count: 0, bare: true };
}

/** With so many points for every copy there could be room for, the rest find none. */
const FULL = 64;

function over(plan: ScatterPlan3D, feet: readonly Footprint[], surface: Surface, read: MaskReading): Scattered {
    const { count, spacing } = plan, seed = Math.trunc(plan.seed), up = upIn(surface.frame);
    const allow = allowed(plan, surface.frame, () => extentOf(surface), read), near = plan.edge > 0 ? nearEdges(surface, plan.edge, plan.slope) : null;
    const area = Math.max(allow.none ? reached(surface, allow.none) : surface.area, 1e-9);
    const wanted = Math.min(count ?? Infinity, MOST_SCATTERED), asked = plan.density ?? Math.max(count!, 1) / area * 1.25;
    let copies = new Copies(plan, feet), taken = 0, before = -1, limit = MOST_POINTS / area;
    if (spacing !== undefined) {
        const least = plan.things.reduce((r, t, i) => Math.min(r, copies.wide(i) * t.size[0] + spacing / 2), Infinity);
        if (least > 0) limit = Math.min(limit, FULL / (Math.PI * least * least));
    }
    // Only as many points as it takes: the first are the same ones of any number.
    const most = count === undefined ? Math.min(asked, limit) : limit;
    let density = Math.min(asked, limit, MOST_SCATTERED * 1.2 / area), points: Points;
    for (;;) {
        copies = new Copies(plan, feet);
        points = pointsOn(surface, density, seed, allow, near);
        const { n, from, own: names, at } = points;
        if (n > 0 && n < wanted && density < most) {
            density = Math.min(density * Math.min(Math.max(wanted / n * 1.1, 1.2), 2), most);
            continue;
        }
        const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => from[a] - from[b] || names[a] - names[b]);
        const largest = (of: (i: number) => number) => plan.things.reduce((most, t, i) => Math.max(most, of(i) * t.size[1]), 0);
        const room = spacing === undefined ? null : new Room(spacing, largest((i) => copies.wide(i)), largest((i) => copies.high(i)), plan.things.map((t) => t.upright), up);
        taken = 0;
        for (const p of order) {
            if (taken >= wanted) break;
            const o = p * 6, own = hash3D(names[p], seed, 3, 1), i = copies.pick(own), size = copies.size(i, own), { upright } = plan.things[i];
            const stands = toward([at[o + 3], at[o + 4], at[o + 5]], upright, up);
            if (room && !room.take(at[o], at[o + 1], at[o + 2], stands, upright > 0, copies.wide(i) * size, copies.high(i) * size)) continue;
            copies.add(i, own, at[o], at[o + 1], at[o + 2], stands, null, size);
            taken++;
        }
        // So many of them, however little of the surface lets them stand: from more points, whose first are the same.
        if (taken >= wanted || density >= most || (room && n > 4 * wanted && taken <= before * 1.02) || n > 40 * wanted) break;
        if (n === 0 && density * area > 1e5) break;
        before = taken;
        density = Math.min(density * 2, most);
    }
    // As many as would stand if there were no most, and room for each.
    const all = plan.density === undefined ? count! : plan.masks.length > 0 || plan.height || plan.slope || plan.clumps || near ? points.n * (asked / density) : asked * area;
    return {
        sets: copies.sets(),
        count: taken,
        ...((taken >= MOST_SCATTERED && all > MOST_SCATTERED * (1 + 1e-9)) || (count === undefined && spacing === undefined && density < asked) ? { over: all }
            : count !== undefined && taken < Math.floor(count) ? { short: Math.floor(count) }
                : count === undefined && spacing !== undefined && all > taken * 20 ? { crowded: all } : {}),
    };
}

function alongLine(plan: ScatterPlan3D, feet: readonly Footprint[], surface: Surface | null, read: MaskReading, frame: Matrix4 | null): Scattered {
    const line = plan.along!, seed = Math.trunc(plan.seed), copies = new Copies(plan, feet);
    const lengths = [0];
    for (let i = 1; i < line.length; i++) {
        const [a, b] = [line[i - 1], line[i]];
        lengths.push(lengths[i - 1] + length(b[0] - a[0], b[1] - a[1], b[2] - a[2]));
    }
    const long = lengths[lengths.length - 1];
    const extent = () => extentOf(surface ?? { frame, corner: Float64Array.from(line.flat()) });
    const allow = allowed(plan, frame, extent, read), near = surface && plan.edge > 0 ? nearEdges(surface, plan.edge, plan.slope) : null;
    const nearest = surface && nearestOn(surface), straight = upIn(frame);
    let taken = 0, k = 0;
    const put = (s: number, own: number, i: number, size: number, shift: number): void => {
        while (k > 0 && lengths[k] > s) k--;
        while (k < line.length - 2 && lengths[k + 1] < s) k++;
        const a = line[k], b = line[Math.min(k + 1, line.length - 1)], span = lengths[k + 1] - lengths[k];
        const t = span > 0 ? (s - lengths[k]) / span : 0, way = [0, 1, 2].map((c) => (span > 0 ? (b[c] - a[c]) / span : c === 0 ? 1 : 0)) as [number, number, number];
        let at: [number, number, number] = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t], up: Vec = [0, 1, 0];
        if (nearest) ({ at, up } = nearest(...at) ?? { at, up });
        if (random(own, KEPT) >= allow.at(...at, ...up) || near?.(...at)) return;
        up = toward(up, plan.things[i].upright, straight);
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
