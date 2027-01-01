/** Surfaces as triangles that can be asked: which point is nearest to one, what a line meets, and whether a place is inside. */

import type { BufferGeometry3D } from "./geometry";
import { invert4, multiply4, type Matrix4 } from "./matrix4";

/** @internal */
export interface SurfaceMesh {
    mesh: BufferGeometry3D;
    at: Matrix4 | null;
}

/**
 * `meshes` in a space that moves and turns with the first of them, and where that space is. Copies are placed in there, so a
 * surface that moves carries them along. Its scale stays in it: a metre is a metre. Of a sheared one it can't be told apart.
 */
/** @internal */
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

/** Without the last digits, which a turn changes. @internal */
export const steady = (v: number) => Math.round(v * 1e8) / 1e8 + 0;

/** The way that is up around the scatter, as seen in its surface's space. */
/** @internal */
export function upIn(frame: Matrix4 | null): readonly [number, number, number] {
    return frame ? [steady(frame[1]), steady(frame[5]), steady(frame[9])] : [0, 1, 0];
}

/** Triangles in the surface's space: three corners and three normals each, and the way each faces. */
/** @internal */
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

/** @internal */
export function surfaceOf(meshes: readonly SurfaceMesh[], part = "", frame: Matrix4 | null = null): Surface {
    let most = 0;
    for (const { mesh } of meshes) most += (mesh.index?.length ?? mesh.position.length / 3) / 3;
    const corner = new Float64Array(Math.ceil(most) * 9), normal = new Float64Array(corner.length), face = new Float64Array(Math.ceil(most) * 3);
    const min: [number, number, number] = [Infinity, Infinity, Infinity], max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    let n = 0, area = 0;
    const p = new Float64Array(9), q = new Float64Array(9);
    for (const { mesh, at } of meshes) {
        const { position, index, parts } = mesh, own = mesh.normal;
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

const LEAF = 8;

/** Things by the boxes around them, a few to a box, and boxes two by two in larger ones: the two in box `i` are 2i and 2i + 1. @internal */
export class Boxes {
    private readonly order: Float64Array;
    private readonly leaves: number;
    private readonly boxes: Float64Array;
    private readonly waiting: number[] = [];

    /** `boxOf` writes the box around thing `i`, the lower corner first. */
    constructor(private readonly n: number, boxOf: (i: number, to: Float64Array) => void) {
        const own = new Float64Array(n * 6), each = new Float64Array(6), lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
        for (let i = 0; i < n; i++) {
            boxOf(i, each);
            own.set(each, i * 6);
            for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], each[k]); hi[k] = Math.max(hi[k], each[3 + k]); }
        }
        const order = this.order = new Float64Array(n), step = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2], 1e-9) / 1023;
        for (let i = 0; i < n; i++) {
            const cell = (k: number) => spread(Math.floor(((own[i * 6 + k] + own[i * 6 + 3 + k]) / 2 - lo[k]) / step));
            order[i] = (cell(0) + cell(1) * 2 + cell(2) * 4) * 4194304 + i;
        }
        order.sort();
        let leaves = 1;
        while (leaves * LEAF < n) leaves *= 2;
        this.leaves = leaves;
        const boxes = this.boxes = new Float64Array(leaves * 12).map((_, i) => (i % 6 < 3 ? Infinity : -Infinity));
        const join = (to: number, from: ArrayLike<number>, o: number) => {
            for (let k = 0; k < 3; k++) { boxes[to + k] = Math.min(boxes[to + k], from[o + k]); boxes[to + 3 + k] = Math.max(boxes[to + 3 + k], from[o + 3 + k]); }
        };
        for (let i = 0; i < n; i++) { order[i] %= 4194304; join((leaves + Math.floor(i / LEAF)) * 6, own, order[i] * 6); }
        for (let i = leaves * 2 - 1; i > 1; i--) join((i >> 1) * 6, boxes, i * 6);
    }

    private off(i: number, x: number, y: number, z: number): number {
        const b = this.boxes, o = i * 6, dx = Math.max(b[o] - x, x - b[o + 3], 0), dy = Math.max(b[o + 1] - y, y - b[o + 4], 0), dz = Math.max(b[o + 2] - z, z - b[o + 5], 0);
        return dx * dx + dy * dy + dz * dz;
    }

    /** Has `look` see each thing whose box may be nearer than the square root of `most`, which it answers with anew. */
    near(x: number, y: number, z: number, most: number, look: (i: number) => number): void {
        const { waiting, leaves, n, order } = this;
        waiting.length = 0;
        if (n > 0) waiting.push(1);
        while (waiting.length > 0) {
            const i = waiting.pop()!;
            // A hair more, as a box's distance and a thing's are rounded each its own way.
            if (this.off(i, x, y, z) > most * (1 + 1e-9)) continue;
            if (i >= leaves) { for (let k = (i - leaves) * LEAF; k < Math.min((i - leaves + 1) * LEAF, n); k++) most = look(order[k]); continue; }
            if (this.off(i * 2, x, y, z) < this.off(i * 2 + 1, x, y, z)) waiting.push(i * 2 + 1, i * 2);
            else waiting.push(i * 2, i * 2 + 1);
        }
    }

    /** Has `look` see each thing whose box a line may go through, both ways from a point. */
    along(from: readonly number[], way: readonly number[], look: (i: number) => void): void {
        const { waiting, leaves, n, order, boxes } = this, hair = Math.max(...boxes.subarray(6, 12).map(Math.abs), 1e-9) * 1e-9;
        waiting.length = 0;
        if (n > 0) waiting.push(1);
        while (waiting.length > 0) {
            const i = waiting.pop()!, o = i * 6;
            let enter = -Infinity, leave = Infinity;
            for (let k = 0; k < 3; k++) {
                const lo = boxes[o + k] - hair - from[k], hi = boxes[o + 3 + k] + hair - from[k];
                if (way[k] === 0) { if (lo > 0 || hi < 0) leave = -Infinity; continue; }
                const a = lo / way[k], b = hi / way[k];
                enter = Math.max(enter, Math.min(a, b));
                leave = Math.min(leave, Math.max(a, b));
            }
            if (!(enter <= leave)) continue;
            if (i >= leaves) for (let k = (i - leaves) * LEAF; k < Math.min((i - leaves + 1) * LEAF, n); k++) look(order[k]);
            else waiting.push(i * 2 + 1, i * 2);
        }
    }
}

/** A point of a surface, and the way up there. @internal */
export interface SurfacePoint { at: [number, number, number]; up: [number, number, number] }

const boxesOf = ({ n, corner: c }: Surface) => new Boxes(n, (t, to) => {
    for (let k = 0; k < 3; k++) {
        const a = c[t * 9 + k], b = c[t * 9 + 3 + k], d = c[t * 9 + 6 + k];
        to[k] = Math.min(a, b, d);
        to[3 + k] = Math.max(a, b, d);
    }
});

/** The point of triangle `t` at these shares of its second and third corner. */
function pointOn({ corner: c, normal: n, face }: Surface, t: number, v: number, w: number): SurfacePoint {
    const o = t * 9, u = 1 - v - w, mix = (of: Float64Array, k: number) => of[o + k] * u + of[o + 3 + k] * v + of[o + 6 + k] * w;
    const nx = mix(n, 0), ny = mix(n, 1), nz = mix(n, 2), l = Math.sqrt(nx * nx + ny * ny + nz * nz);
    return { at: [mix(c, 0), mix(c, 1), mix(c, 2)], up: l > 1e-12 ? [nx / l, ny / l, nz / l] : [face[t * 3], face[t * 3 + 1], face[t * 3 + 2]] };
}

/** Which point of `s` is nearest to one, no farther than `reach`, and the way up there: of two as near, the one of the first triangle. @internal */
export function nearestOn(s: Surface, boxes = boxesOf(s)): (x: number, y: number, z: number, reach?: number) => SurfacePoint | null {
    const { corner: c } = s;
    return (x, y, z, reach = Infinity) => {
        let best = reach * reach, first = -1, bv = 0, bw = 0;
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
            if (d < best || (d === best && (first < 0 || t < first))) { best = d; first = t; bv = v; bw = w; }
            return best;
        };
        boxes.near(x, y, z, best, look);
        return first < 0 ? null : pointOn(s, first, bv, bw);
    };
}

/** What crosses the line through `from` along `way`: the triangle, how many times `way` off, and where on it. */
function crossings(s: Surface, boxes: Boxes, from: readonly number[], way: readonly number[], hair: number, met: (t: number, far: number, v: number, w: number, facing: number) => void): void {
    const { corner: c, face } = s, [dx, dy, dz] = way;
    boxes.along(from, way, (t) => {
        const o = t * 9, ax = c[o + 3] - c[o], ay = c[o + 4] - c[o + 1], az = c[o + 5] - c[o + 2], bx = c[o + 6] - c[o], by = c[o + 7] - c[o + 1], bz = c[o + 8] - c[o + 2];
        const px = dy * bz - dz * by, py = dz * bx - dx * bz, pz = dx * by - dy * bx, flat = ax * px + ay * py + az * pz;
        if (flat === 0) return;
        const sx = from[0] - c[o], sy = from[1] - c[o + 1], sz = from[2] - c[o + 2], v = (sx * px + sy * py + sz * pz) / flat;
        if (v < -hair || v > 1 + hair) return;
        const qx = sy * az - sz * ay, qy = sz * ax - sx * az, qz = sx * ay - sy * ax, w = (dx * qx + dy * qy + dz * qz) / flat;
        if (w < -hair || v + w > 1 + hair) return;
        met(t, (bx * qx + by * qy + bz * qz) / flat, v, w, dx * face[t * 3] + dy * face[t * 3 + 1] + dz * face[t * 3 + 2]);
    });
}

/** Nearly up, and through no edge or corner that things have for being upright. */
const ASKEW = [0.0137, 1, 0.0071];

/** A mesh's surface, ready to be asked. @internal */
export class AskedSurface {
    readonly boxes: Boxes;
    private readonly nearest: ReturnType<typeof nearestOn>;
    constructor(readonly surface: Surface) {
        this.boxes = boxesOf(surface);
        this.nearest = nearestOn(surface, this.boxes);
    }

    near(x: number, y: number, z: number, reach?: number): SurfacePoint | null {
        return this.nearest(x, y, z, reach);
    }

    /** What the line through a point meets, whichever way is nearer: a side turned against `way` before any other. */
    along(from: readonly number[], way: readonly number[]): (SurfacePoint & { far: number; against: boolean }) | null {
        let best: { t: number; far: number; v: number; w: number; against: boolean } | null = null;
        crossings(this.surface, this.boxes, from, way, 1e-9, (t, far, v, w, facing) => {
            const against = facing < 0, off = Math.abs(far), least = best ? Math.abs(best.far) : Infinity;
            if (best && (best.against !== against ? best.against : off > least || (off === least && t > best.t))) return;
            best = { t, far, v, w, against };
        });
        const met = best as { t: number; far: number; v: number; w: number; against: boolean } | null;
        return met && { ...pointOn(this.surface, met.t, met.v, met.w), far: met.far, against: met.against };
    }

    /** Whether a point is in what the surface closes off. Of an open sheet nothing is. */
    holds(x: number, y: number, z: number): boolean {
        const { min, max } = this.surface;
        if (x < min[0] || y < min[1] || z < min[2] || x > max[0] || y > max[1] || z > max[2]) return false;
        let above = 0, below = 0;
        crossings(this.surface, this.boxes, [x, y, z], ASKEW, 0, (_, far) => { if (far > 0) above++; else below++; });
        return above % 2 === 1 && below % 2 === 1;
    }
}

const asked = new WeakMap<object, { of: readonly unknown[]; surfaces: Map<string, AskedSurface> }>();
/** Sizes and parts of one mesh whose surfaces are kept. */
const KEPT = 4;

/** `mesh` moved by `at`, of which a turn and a place are `frame`'s and the rest is in the surface. Kept while the mesh is. @internal */
export function askedSurface(mesh: BufferGeometry3D, at: Matrix4 | null, part = ""): { frame: Matrix4 | null; surface: AskedSurface } {
    const { frame, meshes: [own] } = framed([{ mesh, at }]), of = [mesh.normal, mesh.index, mesh.revision, mesh.parts];
    let known = asked.get(mesh.position);
    if (!known?.of.every((v, i) => v === of[i])) asked.set(mesh.position, (known = { of, surfaces: new Map() }));
    const key = JSON.stringify([part, own.at]);
    let surface = known.surfaces.get(key);
    if (surface) known.surfaces.delete(key);
    else surface = new AskedSurface(surfaceOf([own], part));
    known.surfaces.set(key, surface);
    if (known.surfaces.size > KEPT) known.surfaces.delete(known.surfaces.keys().next().value!);
    return { frame, surface };
}

/** Every third bit of ten. @internal */
export function spread(v: number): number {
    let x = v & 1023;
    x = (x | (x << 16)) & 0x030000ff;
    x = (x | (x << 8)) & 0x0300f00f;
    x = (x | (x << 4)) & 0x030c30c3;
    return (x | (x << 2)) & 0x09249249;
}
