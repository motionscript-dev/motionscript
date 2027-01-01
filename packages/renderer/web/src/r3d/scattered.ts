// What a scene scatters, from frame to frame: which copies it has the renderer keep, and what the renderer has to know of the
// things they are of. Nothing here runs again while neither a surface nor what is asked for changes.

import {
    evaluateParametric, framed, MOST_SCATTERED, multiply4, parseColor, resolveScatter3D, scatterLevels3D, solidOf, surfaceOf, transformMatrix4, upIn,
    type BufferGeometry3D, type Geometry3D, type Material3D, type MaterialParts3D, type Matrix4, type Meshes3D, type Quaternion, type ScatterMask3D, type ScatterOp3D, type ScatterPlan3D, type Scene3DOp, type Solid, type SurfaceMesh,
} from "@motionscript/core";
import type { ModelFile } from "./gltf";
import { modelGeometry, poseModel } from "./model";
import { place, type CopySet, type Footprint, type MaskPicture, type MaskReading, type NearTo, type Scattered } from "./scatter";
import { namesHave, partNames } from "./solids";

/** Where a thing's mesh stands and how fine it is. */
export interface Measured {
    min: readonly [number, number, number];
    max: readonly [number, number, number];
    /** About how wide its finest part is. */
    fine: number;
    /** How far it is from its middle to its farthest side. */
    wide: number;
    /** Its farthest points, one for each of a few ways. */
    points: Float32Array;
}

export interface KeptCopies extends CopySet {
    id: number;
    /** The renderer hasn't got them yet. */
    readonly fresh: boolean;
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

    /** The copies `plan` puts at `slot`, by thing, where the space they are in stands, and what is to be said of them. `own`: where the scatter's line is. */
    copies(slot: string, given: ScatterPlan3D, feet: readonly Footprint[], on: readonly SurfaceMesh[] | null, part: string, read: { picture: MaskReading["picture"]; near(mask: NearMask, frame: Matrix4 | null): NearTo | null }, own: Matrix4 | null = null): { sets: KeptCopies[]; of: Scattered; frame: Matrix4 | null } {
        const { frame, meshes } = framed<{ at: Matrix4 | null }>(on ?? [{ at: own }]), into = meshes[0]?.at;
        const plan = {
            ...given,
            along: given.along && into ? given.along.map(([x, y, z]) => [0, 1, 2].map((k) => into[k] * x + into[4 + k] * y + into[8 + k] * z + into[12 + k]) as [number, number, number]) : given.along,
            things: given.things.map((t) => ({ ...t, colors: t.colors.map((c) => (typeof c === "string" ? parseColor(c) : c)) })),
        };
        const pictures: number[] = [], nears = new Map<ScatterMask3D, NearTo | null>();
        let placed = false;
        plan.masks.forEach(function each(m): void {
            if ("any" in m) { m.any.forEach(each); return; }
            // What it is near to says itself where that is on the surface.
            if ("near" in m) { nears.set(m, read.near(m, frame)); return; }
            if (!("noise" in m)) placed = true;
            if ("picture" in m && typeof m.picture === "string") { const of = read.picture(m); pictures.push(of ? numberOf(of) : 0); }
        });
        // A surface that moves carries its copies along: only what says where around it they stand has them placed again.
        const stands = !frame ? null : placed ? frame : plan.height || plan.slope || plan.things.some((t) => t.upright > 0) ? [upIn(frame), plan.height && Math.round(frame[13] * 1e8)] : null;
        const key = JSON.stringify([{ ...plan, masks: plan.masks.map(unnamed), grow: 0, wind: 0 }, part, feet.map((f) => [f.min, f.max]), on && meshes.map((s, i) => [nameOf(on[i].mesh), s.at]), pictures, stands, ...[...nears.values()].map((n) => n?.key ?? null)]);
        this.live.add(slot);
        let known = this.slots.get(slot);
        if (known?.key !== key) {
            let of: Scattered | undefined;
            for (const other of this.slots.values()) if (other.key === key) of = other.of;
            of ??= place(plan, feet, on && surfaceOf(meshes as readonly SurfaceMesh[], part, frame), { picture: read.picture, near: (m) => nears.get(m) ?? null }, frame);
            this.slots.set(slot, (known = { key, of, ids: of.sets.map(() => this.next++), sent: false }));
        }
        const { of, ids } = known, slotted = known;
        return { sets: of.sets.map((set, i) => ({ ...set, id: ids[i], get fresh() { return !slotted.sent; } })), of, frame };
    }

    /** The renderer has the copies at `slot`. */
    sent(slot: string): void {
        this.slots.get(slot)!.sent = true;
    }
}

export type NearMask = Extract<ScatterMask3D, { near: unknown }>;

/** A mask without what it is near to, which may be a whole scatter with its meshes. */
const unnamed = (m: ScatterMask3D): object => ("any" in m ? { ...m, any: m.any.map(unnamed) } : "near" in m ? { ...m, near: "" } : m);

const numbers = new WeakMap<object, number>();
let numbered = 0;
export function numberOf(of: object): number {
    let known = numbers.get(of);
    if (known === undefined) numbers.set(of, (known = ++numbered));
    return known;
}

const names = new WeakMap<object, { of: readonly unknown[]; name: string }>();

/** The same for the same triangles, which are gone through once for the same arrays. */
export function nameOf(g: BufferGeometry3D): string {
    const of = [g.normal, g.index, g.revision], known = names.get(g.position);
    if (known?.of.every((v, i) => v === of[i])) return known.name;
    let h = 0x811c9dc5, k = 0x9e3779b9;
    const word = new Float32Array(1), bits = new Uint32Array(word.buffer);
    for (const list of [g.position, g.normal, g.index]) for (let i = 0; i < (list?.length ?? 0); i++) {
        word[0] = list![i];
        h = Math.imul(h ^ bits[0], 0x01000193);
        k = Math.imul(k ^ (bits[0] >>> 7), 0x85ebca6b) + h | 0;
    }
    const name = `${g.position.length}#${h >>> 0}#${k >>> 0}`;
    names.set(g.position, { of, name });
    return name;
}

/** Ways to look for a mesh's farthest points in: along the axes, and between them. */
const WAYS = Array.from({ length: 27 }, (_, i) => [i % 3 - 1, Math.floor(i / 3) % 3 - 1, Math.floor(i / 9) - 1]).filter((w) => w.some((v) => v !== 0));

function farthest(position: ArrayLike<number>): Pick<Measured, "wide" | "points"> {
    const most = WAYS.map(() => -Infinity), which = WAYS.map(() => 0);
    let wide = 0;
    for (let i = 0; i + 2 < position.length; i += 3) {
        const x = position[i], y = position[i + 1], z = position[i + 2];
        wide = Math.max(wide, x * x + z * z);
        for (let k = 0; k < WAYS.length; k++) { const w = WAYS[k], d = x * w[0] + y * w[1] + z * w[2]; if (d > most[k]) { most[k] = d; which[k] = i; } }
    }
    return { wide: Math.sqrt(wide), points: Float32Array.from([...new Set(which)].flatMap((i) => [position[i], position[i + 1], position[i + 2]])) };
}

/** Its box, and the mean over its pieces, by their area, of how much of it there is for how far it reaches. */
function measure({ position, index }: BufferGeometry3D): Measured {
    const n = Math.floor(position.length / 3), min: [number, number, number] = [Infinity, Infinity, Infinity], max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < n * 3; i++) { min[i % 3] = Math.min(min[i % 3], position[i]); max[i % 3] = Math.max(max[i % 3], position[i]); }
    if (n === 0) return { min: [0, 0, 0], max: [0, 0, 0], fine: 0, wide: 0, points: new Float32Array(3) };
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
    return { min, max, fine: all > 0 ? sum / all : 0, ...farthest(position) };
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
    return { type: "buffer", position, index, ...(normal && { normal }), uv: again(g.uv, 2), color: again(g.color, 3) };
}

/** The product of `between`, first the outermost. */
export function through(between: readonly Matrix4[]): Matrix4 | null {
    return between.reduce<Matrix4 | null>((all, m) => (all ? multiply4(all, m) : m), null);
}

/** The turn and the place of a matrix that only turns and moves. */
export function posed(m: Matrix4): { position: [number, number, number]; quaternion: Quaternion } {
    const [a, b, c, , d, e, f, , g, h, i] = m;
    const q = a + e + i > 0 ? [f - h, g - c, b - d, a + e + i + 1]
        : a > e && a > i ? [1 + a - e - i, d + b, g + c, f - h]
            : e > i ? [d + b, 1 + e - a - i, h + f, g - c] : [g + c, h + f, 1 + i - a - e, b - d];
    const l = Math.sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]);
    return { position: [m[12], m[13], m[14]], quaternion: { x: q[0] / l, y: q[1] / l, z: q[2] / l, w: q[3] / l } };
}

/** What a node drew, and where in the space of a scatter. */
export interface Drawn {
    of: Geometry3D | Extract<Scene3DOp, { kind: "model" }>;
    at: Matrix4;
}

/** What reads the files and shapes a scatter names; null for what isn't there yet, or can't be. */
export interface Reading {
    mesh(g: Geometry3D): BufferGeometry3D | null;
    model(src: string): ModelFile | null;
    picture(mask: ScatterMask3D): MaskPicture | null;
    /** What a `near` mask of `op` measures to, in the space that stands at `world`. */
    near?(mask: NearMask, op: ScatterOp3D, world: Matrix4, say: Say): NearTo | null;
}

/** Told where in a scatter's options something is wrong, and what. */
export type Say = (what: string, message: string, kind?: "data" | "missing") => void;

interface ThingMeshes {
    meshes: { mesh: BufferGeometry3D; material: Material3D; parts?: MaterialParts3D; given: Geometry3D | null }[];
    missing: boolean;
}

export interface Standing {
    plan: ScatterPlan3D;
    things: ThingMeshes[];
    feet: (Footprint & { fine: number })[];
    sets: KeptCopies[];
    /** The same for the same places. */
    of: Scattered;
    /** Where the copies' space is around the scatter. */
    frame: Matrix4 | null;
}

export const noMesh = (g: Geometry3D) => g.type === "gpu" || g.type === "edges" || g.type === "wireframe";

/** The mesh of `g`, its faces by name where `part` asks for one: a plain shape's go without. */
const meshBy = (g: Geometry3D, part: string | undefined, read: Reading) => read.mesh(part && g.type === "solid" ? solidOf(g).faced() : g);

/**
 * Where the copies of `op` stand, in a node that stands at `parent`. `around`: what the nearest node around it draws that draws anything.
 * Null where there are none, or something isn't there yet: a surface is waited for, and so is a thing, as its size says where the others have room.
 */
export function stand(table: ScatterTable, slot: string, op: ScatterOp3D, parent: Matrix4, around: () => readonly Drawn[] | null, read: Reading, say: Say): Standing | null {
    const plan = resolveScatter3D(op.options, op.things, say);
    if (op.things.length === 0) {
        say("things", "Nothing is scattered: `things` has none. Give it a geometry and a fill, as in `{ geometry: Solid.sphere({ radius: 0.02 }), fill: \"#888\" }`.");
        return null;
    }
    const things = op.things.map((thing): ThingMeshes => {
        if (thing.src !== undefined) {
            const file = read.model(thing.src);
            return { meshes: file ? modelMeshes(file, thing.parts).map((m) => ({ ...m, given: null })) : [], missing: !file };
        }
        const g = thing.geometry;
        if (!g || noMesh(g)) {
            say("things", g ? `A thing's geometry is of type "${g.type}", which can't be scattered: it takes a \`Solid\`, a mesh or a model.` : "A thing has neither a `geometry` nor a model's `src`, and is left out.");
            return { meshes: [], missing: false };
        }
        const mesh = read.mesh(g);
        return { meshes: mesh ? [{ mesh, material: thing.material, parts: thing.parts, given: g }] : [], missing: !mesh };
    });
    const feet = things.map(({ meshes }) => {
        const all = meshes.map((m) => table.measure(m.mesh));
        const most = (pick: (m: Measured, k: number) => number, of: (...v: number[]) => number) => [0, 1, 2].map((k) => (all.length > 0 ? of(...all.map((m) => pick(m, k))) : 0)) as [number, number, number];
        return {
            min: most((m, k) => m.min[k], Math.min), max: most((m, k) => m.max[k], Math.max), fine: all.length > 0 ? all.reduce((sum, m) => sum + m.fine, 0) / all.length : 0,
            wide: Math.max(0, ...all.map((m) => m.wide)), points: Float32Array.from(all.flatMap((m) => [...m.points])),
        };
    });

    const own = op.transform ? transformMatrix4(op.transform, parent) : null;
    let on: SurfaceMesh[] | null = null;
    if (op.on) {
        if (noMesh(op.on)) {
            say("on", `The surface is of type "${op.on.type}", which only the GPU or no one knows the triangles of: scatter on a \`Solid\`, a mesh or a model.`);
            return null;
        }
        const mesh = meshBy(op.on, op.part, read);
        if (!mesh) return null;
        on = [{ mesh, at: own }];
    } else if (!plan.along) {
        const drawn = around();
        if (!drawn) {
            say("on", "There is nothing to scatter on: put this node inside the one that draws the surface, or give the surface as `on`.");
            return null;
        }
        on = [];
        for (const { of, at: inside } of drawn) {
            const at = own ? multiply4(own, inside) : inside;
            if ("kind" in of) {
                const file = read.model(of.src);
                if (!file) return null;
                for (const { mesh } of modelMeshes(file)) on.push({ mesh, at });
            } else if (!noMesh(of)) {
                const mesh = meshBy(of, op.part, read);
                if (!mesh) return null;
                on.push({ mesh, at });
            }
        }
    }
    if (things.some((t) => t.missing)) return null;
    if (op.part && on) {
        const names = [...new Set(on.flatMap((s) => partNames(s.mesh) ?? []))];
        if (!names.includes(op.part)) {
            say("part", `\`part\` is "${op.part}", but nothing on the surface is called that. ${namesHave(op.part, names, on.some((s) => "solid" in s.mesh))}`, "missing");
            return null;
        }
    }
    const lengths = [0, 4, 8].map((c) => Math.hypot(parent[c], parent[c + 1], parent[c + 2]));
    if (Math.max(...lengths) > Math.min(...lengths) * 1.05) {
        say("scale", "This scatter is inside something scaled by more along one axis than another, which stretches every copy and what counts as a square metre. Make the shape itself wider in place of scaling its node, or put the scatter beside that node and give both the surface and its scale: `scatter({ on: shape, scale: [2, 1, 1] })`.");
    }

    const { sets, of, frame } = table.copies(slot, plan, feet, on, op.part ?? "", { picture: read.picture, near: (mask, frame) => read.near?.(mask, op, frame ? multiply4(parent, frame) : parent, say) ?? null }, own);
    const round = (n: number) => Math.round(n).toLocaleString("en-US");
    const nothing = plan.density === 0 || plan.count === 0;
    if (of.bare) say("on", "The surface has no area, so nothing stands on it: see that it has triangles, and that no size or scale of it is 0.");
    else if (of.over !== undefined) say("density", `This scatter asks for about ${round(of.over)} copies, and ${round(of.count)} are drawn: ${round(MOST_SCATTERED)} is the most there are. Lower \`density\`, cover less with a \`mask\`, or scatter larger things, such as a tuft for a blade.`);
    else if (of.short !== undefined) say("count", `This scatter asks for ${round(of.short)} copies, and only ${round(of.count)} find a place${plan.spacing !== undefined ? " that far apart" : ""} where its slope, height, mask and edge let them.`);
    else if (of.crowded !== undefined && of.count > 0) say("spacing", `This scatter asks for about ${round(of.crowded)} copies, and only ${round(of.count)} find room \`spacing\` apart: more \`density\` adds nothing. Lower \`density\` or \`spacing\`, or scatter smaller things.`);
    else if (of.count === 0 && !nothing && !(plan.along && plan.along.length < 2)) say("nowhere", "No copy finds a place on this surface: see its size against the density, and its `slope`, `height`, `mask`, `edge` and `spacing`.");
    return { plan, things, feet, sets, of, frame };
}

/** A geometry as triangles, once it is read. */
export function meshIn(g: Geometry3D | null): BufferGeometry3D | null {
    if (g?.type === "parametric") return evaluateParametric(g);
    return g?.type === "buffer" ? g : null;
}

/** The triangles things stand on and by, out of what a host has of solids and models. */
export function hostMeshes(solid: (s: Solid) => Geometry3D | null, model: (src: string) => ModelFile | null): Meshes3D {
    return {
        geometry(g, parts) {
            if (g.type === "solid") return meshIn(solid(parts ? solidOf(g).faced() : solidOf(g)));
            if (g.type !== "modelGeometry") return meshIn(g);
            const file = model(g.src);
            return file && modelGeometry(file, g.node);
        },
        model(src) {
            const file = model(src);
            return file && modelMeshes(file).map((m) => m.mesh);
        },
    };
}
