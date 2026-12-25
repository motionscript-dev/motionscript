// What a scene scatters, from frame to frame: which copies it has the renderer keep, and what the renderer has to know of the
// things they are of. Nothing here runs again while neither a surface nor what is asked for changes.

import {
    multiply4, parseColor, scatterLevels3D, solidOf,
    type BufferGeometry3D, type Geometry3D, type Material3D, type MaterialParts3D, type Matrix4, type ScatterMask3D, type ScatterPlan3D,
} from "@motionscript/core";
import type { ModelFile } from "./gltf";
import { poseModel } from "./model";
import { place, surfaceOf, type CopySet, type Footprint, type MaskPicture, type Scattered, type SurfaceMesh } from "./scatter";

/** Where a thing's mesh stands and how fine it is. */
export interface Measured {
    min: readonly [number, number, number];
    max: readonly [number, number, number];
    /** About how wide its finest part is. */
    fine: number;
}

export interface KeptCopies extends CopySet {
    id: number;
    /** The renderer hasn't got them yet. */
    fresh: boolean;
}

interface Slot {
    key: string;
    of: Scattered;
    ids: number[];
    sent: boolean;
}

export class ScatterTable {
    private next = 1;
    private slots = new Map<string, Slot>();
    private live = new Set<string>();
    private measured = new Map<string, Measured>();
    private used = new Set<string>();

    begin(): void {
        this.live.clear();
        this.used.clear();
    }

    /** Forgets what the frame didn't draw, as the renderer does. */
    end(): void {
        for (const key of this.slots.keys()) if (!this.live.has(key)) this.slots.delete(key);
        for (const key of this.measured.keys()) if (!this.used.has(key)) this.measured.delete(key);
    }

    measure(mesh: BufferGeometry3D): Measured {
        const key = nameOf(mesh);
        this.used.add(key);
        let known = this.measured.get(key);
        if (!known) this.measured.set(key, (known = measure(mesh)));
        return known;
    }

    /** The copies `plan` puts at `slot`, by thing, and what is to be said of them. */
    copies(slot: string, given: ScatterPlan3D, feet: readonly Footprint[], on: readonly SurfaceMesh[] | null, part: string, picture: (mask: ScatterMask3D) => MaskPicture | null): { sets: KeptCopies[]; of: Scattered } {
        const plan = { ...given, things: given.things.map((t) => ({ ...t, colors: t.colors.map((c) => (typeof c === "string" ? parseColor(c) : c)) })) };
        const pictures: number[] = [];
        const look = (mask: ScatterMask3D): MaskPicture | null => {
            const of = picture(mask);
            pictures.push(of ? numberOf(of) : 0);
            return of;
        };
        plan.masks.forEach(function each(m): void { if ("any" in m) m.any.forEach(each); else if ("picture" in m && typeof m.picture === "string") look(m); });
        const key = JSON.stringify([{ ...plan, grow: 0, wind: 0 }, part, feet.map((f) => [f.min, f.max]), on?.map((s) => [nameOf(s.mesh), s.at]), pictures]);
        this.live.add(slot);
        let known = this.slots.get(slot);
        if (known?.key !== key) {
            const of = place(plan, feet, on && surfaceOf(on, part), picture);
            this.slots.set(slot, (known = { key, of, ids: of.sets.map(() => this.next++), sent: false }));
        }
        const fresh = !known.sent;
        known.sent = true;
        return { sets: known.of.sets.map((set, i) => ({ ...set, id: known.ids[i], fresh })), of: known.of };
    }
}

const numbers = new WeakMap<object, number>();
let numbered = 0;
function numberOf(of: object): number {
    let known = numbers.get(of);
    if (known === undefined) numbers.set(of, (known = ++numbered));
    return known;
}

/** The same for the same triangles. Those of a mesh that says it doesn't change, or by which revision, aren't looked at. */
function nameOf(g: BufferGeometry3D): string {
    if (g.staticData === true) return `${numberOf(g.position)}.${g.index ? numberOf(g.index) : 0}.${g.normal ? numberOf(g.normal) : 0}`;
    const { revision } = g as { revision?: number };
    if (revision !== undefined) return `${numberOf(g.position)}r${revision}`;
    let h = 0x811c9dc5, k = 0x9e3779b9;
    const word = new Float32Array(1), bits = new Uint32Array(word.buffer);
    for (const list of [g.position, g.normal, g.index]) for (let i = 0; i < (list?.length ?? 0); i++) {
        word[0] = list![i];
        h = Math.imul(h ^ bits[0], 0x01000193);
        k = Math.imul(k ^ (bits[0] >>> 7), 0x85ebca6b) + h | 0;
    }
    return `${g.position.length}#${h >>> 0}#${k >>> 0}`;
}

/** Its box, and the mean over its pieces, by their area, of how much of it there is for how far it reaches. */
function measure({ position, index }: BufferGeometry3D): Measured {
    const n = Math.floor(position.length / 3), min: [number, number, number] = [Infinity, Infinity, Infinity], max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < n * 3; i++) { min[i % 3] = Math.min(min[i % 3], position[i]); max[i % 3] = Math.max(max[i % 3], position[i]); }
    if (n === 0) return { min: [0, 0, 0], max: [0, 0, 0], fine: 0 };
    // Corners that a crease or a seam has twice are one.
    const at = new Map<string, number>(), own = new Uint32Array(n), up = new Uint32Array(n).map((_, i) => i);
    for (let i = 0; i < n; i++) {
        const key = `${position[i * 3]},${position[i * 3 + 1]},${position[i * 3 + 2]}`, known = at.get(key);
        if (known === undefined) at.set(key, i);
        own[i] = known ?? i;
    }
    const root = (i: number): number => { while (up[i] !== i) i = up[i] = up[up[i]]; return i; };
    const count = index?.length ?? n, corner = (i: number) => own[index ? index[i] : i];
    for (let i = 0; i + 2 < count; i += 3) { const r = root(corner(i)); up[root(corner(i + 1))] = r; up[root(corner(i + 2))] = r; }
    interface Piece { area: number; x: number; y: number; z: number; box: number[] }
    const pieces = new Map<number, Piece>();
    for (let i = 0; i + 2 < count; i += 3) {
        const [a, b, c] = [corner(i) * 3, corner(i + 1) * 3, corner(i + 2) * 3], r = root(a / 3);
        let p = pieces.get(r);
        if (!p) pieces.set(r, (p = { area: 0, x: 0, y: 0, z: 0, box: [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity] }));
        const [ux, uy, uz, vx, vy, vz] = [0, 1, 2].map((k) => position[b + k] - position[a + k]).concat([0, 1, 2].map((k) => position[c + k] - position[a + k]));
        const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
        p.area += Math.sqrt(x * x + y * y + z * z) / 2;
        p.x += x / 2; p.y += y / 2; p.z += z / 2;
        for (const o of [a, b, c]) for (let k = 0; k < 3; k++) { p.box[k] = Math.min(p.box[k], position[o + k]); p.box[3 + k] = Math.max(p.box[3 + k], position[o + k]); }
    }
    let sum = 0, all = 0;
    for (const { area, x, y, z, box } of pieces.values()) {
        const long = Math.sqrt((box[3] - box[0]) ** 2 + (box[4] - box[1]) ** 2 + (box[5] - box[2]) ** 2);
        // One that is closed, or has a face for either side, shows half of what it has.
        const shown = Math.sqrt(x * x + y * y + z * z) < area * 0.05 ? area / 2 : area;
        if (long > 0) { sum += (shown / long) * area; all += area; }
    }
    return { min, max, fine: all > 0 ? sum / all : 0 };
}

const levels = new Map<string, ReturnType<typeof scatterLevels3D>>();

/** Simpler ones of a thing; a solid's by its recipe. */
export function levelsOf(geometry: Geometry3D): ReturnType<typeof scatterLevels3D> {
    if (geometry.type !== "solid") return scatterLevels3D(geometry);
    const { key } = solidOf(geometry);
    let known = levels.get(key);
    if (!known) {
        if (levels.size >= 256) levels.clear();
        levels.set(key, (known = scatterLevels3D(geometry)));
    }
    return known;
}

const still = new WeakMap<ModelFile, (BufferGeometry3D | null)[]>();

/** A model file as meshes that stand where its nodes put them at rest, with what each is made of. */
export function modelMeshes(file: ModelFile, parts?: MaterialParts3D): { mesh: BufferGeometry3D; material: Material3D }[] {
    const posed = poseModel(file, [], parts);
    let baked = still.get(file);
    if (!baked) {
        baked = posed.map(({ primitive, matrices, joints }) => (primitive.kind === "mesh" ? bake(primitive.geometry, matrices, joints) : null));
        still.set(file, baked);
    }
    return posed.flatMap(({ material }, i) => { const mesh = baked[i]; return mesh ? [{ mesh, material }] : []; });
}

/** `g` at each of `matrices`, its joints where they are. */
function bake(g: BufferGeometry3D & { skin?: { joints: ArrayLike<number>; weights: ArrayLike<number> } }, matrices: Float32Array, joints?: Float32Array): BufferGeometry3D {
    const n = g.position.length / 3, times = matrices.length / 16, from = g.index ?? Uint32Array.from({ length: n }, (_, i) => i);
    const position = new Float32Array(n * 3 * times), normal = g.normal && new Float32Array(n * 3 * times), index = new Uint32Array(from.length * times);
    const again = (list: ArrayLike<number> | undefined, width: number) => {
        if (!list) return undefined;
        const out = new Float32Array(n * width * times);
        for (let t = 0; t < times; t++) out.set(list, t * n * width);
        return out;
    };
    for (let t = 0; t < times; t++) {
        const m = matrices.subarray(t * 16, t * 16 + 16);
        const mirrored = m[0] * (m[5] * m[10] - m[6] * m[9]) - m[4] * (m[1] * m[10] - m[2] * m[9]) + m[8] * (m[1] * m[6] - m[2] * m[5]) < 0;
        for (let i = 0; i < n; i++) {
            // Rows of what moves this corner.
            let r: number[] = [m[0], m[4], m[8], m[12], m[1], m[5], m[9], m[13], m[2], m[6], m[10], m[14]];
            if (joints && g.skin) {
                const s = new Array<number>(12).fill(0);
                for (let j = 0; j < 4; j++) for (let k = 0; k < 12; k++) s[k] += g.skin.weights[i * 4 + j] * joints[g.skin.joints[i * 4 + j] * 12 + k];
                const a = r;
                r = [0, 1, 2].flatMap((row) => [0, 1, 2, 3].map((c) => a[row * 4] * s[c] + a[row * 4 + 1] * s[4 + c] + a[row * 4 + 2] * s[8 + c] + (c === 3 ? a[row * 4 + 3] : 0)));
            }
            const o = (t * n + i) * 3, x = g.position[i * 3], y = g.position[i * 3 + 1], z = g.position[i * 3 + 2];
            for (let k = 0; k < 3; k++) position[o + k] = r[k * 4] * x + r[k * 4 + 1] * y + r[k * 4 + 2] * z + r[k * 4 + 3];
            if (!normal) continue;
            const [a, b, c] = [g.normal![i * 3], g.normal![i * 3 + 1], g.normal![i * 3 + 2]], sign = mirrored ? -1 : 1;
            const nx = (r[5] * r[10] - r[6] * r[9]) * a + (r[6] * r[8] - r[4] * r[10]) * b + (r[4] * r[9] - r[5] * r[8]) * c;
            const ny = (r[2] * r[9] - r[1] * r[10]) * a + (r[0] * r[10] - r[2] * r[8]) * b + (r[1] * r[8] - r[0] * r[9]) * c;
            const nz = (r[1] * r[6] - r[2] * r[5]) * a + (r[2] * r[4] - r[0] * r[6]) * b + (r[0] * r[5] - r[1] * r[4]) * c;
            const l = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
            normal[o] = nx / l * sign; normal[o + 1] = ny / l * sign; normal[o + 2] = nz / l * sign;
        }
        for (let i = 0; i < from.length; i++) index[t * from.length + i] = t * n + from[mirrored ? i - (i % 3) + (2 - (i % 3)) : i];
    }
    return { type: "buffer", staticData: true, position, index, ...(normal ? { normal } : { computeNormals: true }), uv: again(g.uv, 2), color: again(g.color, 3) };
}

/** The product of `between`, first the outermost. */
export function through(between: readonly Matrix4[]): Matrix4 | null {
    return between.reduce<Matrix4 | null>((all, m) => (all ? multiply4(all, m) : m), null);
}
