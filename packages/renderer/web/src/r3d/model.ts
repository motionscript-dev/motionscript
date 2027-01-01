// A glTF file posed at a time: what a `model` op draws, part by part.

import { partMaterial3D, type BufferGeometry3D, type Material3D, type MaterialParts3D, type ModelAnimation3D } from "@motionscript/core";
import { type ModelChannel, type ModelFile, type ModelGeometry, type ModelPrimitive } from "./gltf";

export interface ModelPart {
    primitive: ModelPrimitive;
    material: Material3D;
    /** The name it has a material of its own by. */
    own?: string;
    /** Where it is in the model, one column-major matrix a copy. */
    matrices: Float32Array;
    /** How many metres a unit of its vertices is along each axis, as the file at rest places it: what its pictures' size is measured by. */
    unit: readonly [number, number, number];
    /** A skinned part: 12 floats (three rows) a joint, and the box it fills now. */
    joints?: Float32Array;
    bounds?: Float32Array;
    /** One weight a morph target. */
    weights?: number[];
}

const IDENTITY = Float32Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

/** What `file` shows with `animations` blended over its rest pose. */
export function poseModel(file: ModelFile, animations: readonly ModelAnimation3D[] = [], own: MaterialParts3D = {}): ModelPart[] {
    const pose = poseOf(file, animations);
    const world = worldOf(file, pose.now);
    const units = unitsOf(file);
    const skins = new Map<number, Float32Array>();
    const jointsOf = (index: number): Float32Array => {
        let out = skins.get(index);
        if (!out) {
            const { joints, inverse } = file.skins[index];
            skins.set(index, (out = new Float32Array(joints.length * 12)));
            for (let j = 0; j < joints.length; j++) multiplyRows(world, joints[j] * 16, inverse, j * 16, out, j * 12);
        }
        return out;
    };

    const parts: ModelPart[] = [], apart = Object.keys(own).some((name) => name.startsWith(MESH_KEY));
    for (const i of file.order) {
        const node = file.nodes[i];
        if (node.mesh === undefined) continue;
        const mesh = file.meshes[node.mesh];
        for (const [j, primitive] of mesh.primitives.entries()) {
            const { name, material } = file.materials[primitive.material];
            const by = ownName(own, apart ? meshKey(i, j) : undefined, node.name, mesh.name, name);
            const skinned = node.skin !== undefined && primitive.geometry.skin !== undefined;
            const joints = skinned ? jointsOf(node.skin!) : undefined;
            const placed = world.subarray(i * 16, i * 16 + 16);
            let matrices: Float32Array = skinned ? IDENTITY : placed;
            if (node.instances && !skinned) {
                matrices = new Float32Array(node.instances.length);
                for (let k = 0; k < matrices.length; k += 16) multiply(placed, 0, node.instances, k, matrices, k);
            }
            const count = primitive.geometry.morphs?.length ?? 0;
            const given = pose.weights.get(i) ?? node.weights ?? mesh.weights ?? [];
            parts.push({
                primitive,
                material: by === undefined ? material : partMaterial3D(material, own[by]!),
                own: by,
                matrices,
                unit: skinned ? units.skins[node.skin!] : units.nodes[i],
                joints,
                bounds: movedBox(primitive, joints, given),
                weights: count ? Array.from({ length: count }, (_, k) => given[k] ?? 0) : undefined,
            });
        }
    }
    return parts;
}

/** Where every node is, in the model. */
function worldOf(file: ModelFile, pose: Float64Array): Float32Array {
    const world = new Float32Array(file.nodes.length * 16);
    for (const i of file.order) {
        const parent = file.nodes[i].parent;
        if (parent < 0) composeAt(pose, i * PLACE, world, i * 16);
        else {
            composeAt(pose, i * PLACE, local, 0);
            multiply(world, parent * 16, local, 0, world, i * 16);
        }
    }
    return world;
}

const local = new Float32Array(16), scratch = new Float32Array(16);

function jointAt(world: Float32Array, node: number, inverse: Float32Array, j: number): Float32Array {
    multiply(world, node * 16, inverse, j * 16, scratch, 0);
    return scratch;
}

type Unit = readonly [number, number, number];
const fileUnits = new WeakMap<ModelFile, { nodes: Unit[]; skins: Unit[] }>();

/** The scale of every node of a file at rest, and of every skin: what its joints do to a vertex, taken together. */
function unitsOf(file: ModelFile): { nodes: Unit[]; skins: Unit[] } {
    let units = fileUnits.get(file);
    if (!units) {
        const world = worldOf(file, poserOf(file).rest);
        const usable = (v: number) => (Number.isFinite(v) && v > 0 ? v : 1);
        const nodes = file.nodes.map((_, i): Unit => {
            const along = (c: number) => usable(Math.hypot(world[i * 16 + c * 4], world[i * 16 + c * 4 + 1], world[i * 16 + c * 4 + 2]));
            return [along(0), along(1), along(2)];
        });
        const skins = file.skins.map(({ joints, inverse }): Unit => {
            const sum = joints.reduce((all, node, j) => all + Math.cbrt(Math.abs(determinant(jointAt(world, node, inverse, j)))), 0);
            const k = usable(sum / joints.length);
            return [k, k, k];
        });
        fileUnits.set(file, (units = { nodes, skins }));
    }
    return units;
}

function determinant(m: ArrayLike<number>): number {
    return m[0] * (m[5] * m[10] - m[6] * m[9]) - m[4] * (m[1] * m[10] - m[2] * m[9]) + m[8] * (m[1] * m[6] - m[2] * m[5]);
}

const MESH_KEY = "review:mesh:";

/** What reaches one primitive of one node, whatever names it shares: `colourGlb` counts them the same. */
export const meshKey = (node: number, primitive: number): string => `${MESH_KEY}${node}:${primitive}`;

function ownName(parts: MaterialParts3D, ...names: (string | undefined)[]): string | undefined {
    return names.find((n) => n !== undefined && Object.hasOwn(parts, n) && parts[n]);
}

/** What `parts` say of a primitive, by its node's name, its mesh's or its material's. */
export function ownMaterial(parts: MaterialParts3D, ...names: (string | undefined)[]): Material3D | undefined {
    const name = ownName(parts, ...names);
    return name === undefined ? undefined : parts[name];
}

const geometries = new WeakMap<ModelFile, Map<string, BufferGeometry3D | null>>();

/** The geometry of node (or mesh) `name`, or of the first mesh, its primitives as one. */
export function modelGeometry(file: ModelFile, name: string | undefined): BufferGeometry3D | null {
    let known = geometries.get(file);
    if (!known) geometries.set(file, (known = new Map()));
    const key = name ?? "";
    let found = known.get(key);
    if (found === undefined) {
        const index = name === undefined
            ? file.order.map((i) => file.nodes[i].mesh).find((m) => m !== undefined)
            : file.nodes.find((n) => n.name === name && n.mesh !== undefined)?.mesh ?? file.meshes.findIndex((m) => m.name === name);
        const mesh = index === undefined ? undefined : file.meshes[index];
        found = mesh ? merge(mesh.primitives.filter((p) => p.kind === "mesh")) : null;
        known.set(key, found);
    }
    return found;
}

function merge(primitives: readonly ModelPrimitive[]): BufferGeometry3D | null {
    if (primitives.length === 0) return null;
    const list = primitives.map((p) => p.geometry);
    const vertices = list.reduce((n, g) => n + g.position.length / 3, 0);
    const all = (pick: (g: BufferGeometry3D) => ArrayLike<number> | undefined, width: number): Float32Array | undefined => {
        if (!list.some((g) => pick(g))) return undefined;
        const out = new Float32Array(vertices * width);
        let at = 0;
        for (const g of list) {
            const part = pick(g);
            if (part) out.set(part, at);
            at += (g.position.length / 3) * width;
        }
        return out;
    };
    const index: number[] = [];
    let base = 0;
    for (const g of list) {
        const n = g.position.length / 3;
        for (let i = 0; i < (g.index?.length ?? n); i++) index.push(base + (g.index ? g.index[i] : i));
        base += n;
    }
    const normal = list.every((g) => g.normal) ? all((g) => g.normal, 3) : undefined;
    return {
        type: "buffer", position: all((g) => g.position, 3)!, index: Uint32Array.from(index),
        ...(normal && { normal }),
        uv: all((g) => g.uv, 2), color: list.every((g) => g.color) ? all((g) => g.color, 3) : undefined,
    };
}

/** How many numbers say where a node is: three of a translation, four of a rotation, three of a scale. */
const PLACE = 10;
const PARTS = { translation: { at: 0, width: 3, nth: 0 }, rotation: { at: 3, width: 4, nth: 1 }, scale: { at: 7, width: 3, nth: 2 } } as const;

/** What a file's poses are worked out in, one after another: a crowd poses the same file hundreds of times a frame. */
interface Poser {
    /** Every node's place as the file has it, and as it is posed. */
    rest: Float64Array;
    now: Float64Array;
    /** How much of each of a node's three parts the clips so far have said. */
    said: Float64Array;
    weights: Map<number, ArrayLike<number>>;
}

const posers = new WeakMap<ModelFile, Poser>();

function poserOf(file: ModelFile): Poser {
    let poser = posers.get(file);
    if (!poser) {
        const rest = new Float64Array(file.nodes.length * PLACE);
        file.nodes.forEach((n, i) => { rest.set(n.position, i * PLACE); rest.set(n.rotation, i * PLACE + 3); rest.set(n.scale, i * PLACE + 7); });
        posers.set(file, poser = { rest, now: rest.slice(), said: new Float64Array(file.nodes.length * 3), weights: new Map() });
    }
    return poser;
}

const value = new Float64Array(4);

/** Mixes the clips by weight, over the rest pose where they don't add up to one. Good until the file is posed again. */
function poseOf(file: ModelFile, animations: readonly ModelAnimation3D[]): Poser {
    const poser = poserOf(file), { rest, now, said } = poser;
    now.set(rest);
    poser.weights = new Map();
    said.fill(0);
    const morphs = new Map<number, { weights: Float64Array; total: number }>();
    for (const a of animations) {
        const weight = a.weight ?? 1;
        const clip = typeof a.clip === "string" ? file.clips.find((c) => c.name === a.clip) : file.clips[a.clip ?? 0];
        if (!clip || !(weight > 0)) continue;
        const time = clip.duration > 0 && Number.isFinite(a.time) ? ((a.time % clip.duration) + clip.duration) % clip.duration : 0;
        for (const channel of clip.channels) {
            if (channel.path === "weights") {
                const width = widthOf(channel), had = morphs.get(channel.node), here = new Float64Array(width);
                sample(channel, time, width, here);
                const total = (had?.total ?? 0) + weight;
                if (had) towards(here, had.weights, here, 1 - weight / total);
                morphs.set(channel.node, { weights: here, total });
                continue;
            }
            const { at, width, nth } = PARTS[channel.path], to = channel.node * PLACE + at, told = channel.node * 3 + nth;
            if (!channel.times.length) continue;
            sample(channel, time, width, value);
            const total = (said[told] += weight);
            if (total === weight) for (let i = 0; i < width; i++) now[to + i] = value[i];
            else if (width === 4) slerp(now, to, value, 0, weight / total, now, to);
            else for (let i = 0; i < width; i++) now[to + i] += (value[i] - now[to + i]) * (weight / total);
        }
    }
    for (const part of Object.values(PARTS)) {
        for (let node = 0; node < file.nodes.length; node++) {
            const total = said[node * 3 + part.nth], to = node * PLACE + part.at;
            if (!(total > 0 && total < 1)) continue;
            if (part.width === 4) slerp(rest, to, now, to, total, now, to);
            else for (let i = 0; i < part.width; i++) now[to + i] = rest[to + i] + (now[to + i] - rest[to + i]) * total;
        }
    }
    for (const [node, { weights, total }] of morphs) {
        const n = file.nodes[node], still = n.weights ?? (n.mesh === undefined ? undefined : file.meshes[n.mesh].weights);
        if (total < 1 && still) towards(weights, still, weights, total);
        poser.weights.set(node, weights);
    }
    return poser;
}

/** `a` moved by `t` to `b`, into `out`; one has nothing to move to where `b` ends. */
function towards(out: Float64Array, a: ArrayLike<number>, b: ArrayLike<number>, t: number): void {
    for (let i = 0; i < out.length; i++) out[i] = (a[i] ?? 0) + ((b[i] ?? a[i] ?? 0) - (a[i] ?? 0)) * t;
}

function slerp(a: ArrayLike<number>, at: number, b: ArrayLike<number>, bt: number, t: number, out: Float64Array, to: number): void {
    const ax = a[at], ay = a[at + 1], az = a[at + 2], aw = a[at + 3], bx = b[bt], by = b[bt + 1], bz = b[bt + 2], bw = b[bt + 3];
    const dot = ax * bx + ay * by + az * bz + aw * bw, near = Math.abs(dot);
    let ka = 1 - t, kb = t;
    if (near < 0.9995) {
        const angle = Math.acos(near), s = Math.sin(angle);
        ka = Math.sin((1 - t) * angle) / s;
        kb = Math.sin(t * angle) / s;
    }
    if (dot < 0) kb = -kb;
    out[to] = ax * ka + bx * kb;
    out[to + 1] = ay * ka + by * kb;
    out[to + 2] = az * ka + bz * kb;
    out[to + 3] = aw * ka + bw * kb;
    unit(out, to);
}

function unit(q: Float64Array, at: number): void {
    const length = Math.sqrt(q[at] * q[at] + q[at + 1] * q[at + 1] + q[at + 2] * q[at + 2] + q[at + 3] * q[at + 3]) || 1;
    for (let i = 0; i < 4; i++) q[at + i] /= length;
}

const widthOf = (c: ModelChannel): number => (c.times.length ? c.values.length / c.times.length / (c.interpolation === "CUBICSPLINE" ? 3 : 1) : 0);

/** The `width` numbers `c` says at `time`, into the start of `out`. */
function sample(c: ModelChannel, time: number, width: number, out: Float64Array): void {
    const { times, values, interpolation } = c;
    const cubic = interpolation === "CUBICSPLINE", step = cubic ? width * 3 : width, mid = cubic ? width : 0;
    const last = times.length - 1;
    if (last < 0) return;
    let lo = 0, hi = last;
    if (time <= times[0]) hi = 0;
    else if (time >= times[last]) lo = last;
    else {
        while (hi - lo > 1) {
            const half = (lo + hi) >> 1;
            if (times[half] <= time) lo = half;
            else hi = half;
        }
        if (interpolation === "STEP") hi = lo;
    }
    const a = lo * step + mid, b = hi * step + mid;
    if (lo === hi || hi === 0) {
        for (let i = 0; i < width; i++) out[i] = values[a + i];
        return;
    }
    const span = times[hi] - times[lo], t = (time - times[lo]) / span;
    if (cubic) {
        const t2 = t * t, t3 = t2 * t;
        for (let i = 0; i < width; i++) out[i] = (2 * t3 - 3 * t2 + 1) * values[a + i] + (t3 - 2 * t2 + t) * span * values[a + width + i] + (-2 * t3 + 3 * t2) * values[b + i] + (t3 - t2) * span * values[b - width + i];
        if (c.path === "rotation") unit(out, 0);
    }
    else if (c.path === "rotation") slerp(values, a, values, b, t, out, 0);
    else for (let i = 0; i < width; i++) out[i] = values[a + i] + (values[b + i] - values[a + i]) * t;
}

/** The place at `at` of `pose` as a column-major matrix. */
function composeAt(pose: Float64Array, at: number, out: Float32Array, to: number): void {
    const x = pose[at + 3], y = pose[at + 4], z = pose[at + 5], w = pose[at + 6], sx = pose[at + 7], sy = pose[at + 8], sz = pose[at + 9];
    out[to] = (1 - 2 * (y * y + z * z)) * sx;
    out[to + 1] = 2 * (x * y + z * w) * sx;
    out[to + 2] = 2 * (x * z - y * w) * sx;
    out[to + 3] = 0;
    out[to + 4] = 2 * (x * y - z * w) * sy;
    out[to + 5] = (1 - 2 * (x * x + z * z)) * sy;
    out[to + 6] = 2 * (y * z + x * w) * sy;
    out[to + 7] = 0;
    out[to + 8] = 2 * (x * z + y * w) * sz;
    out[to + 9] = 2 * (y * z - x * w) * sz;
    out[to + 10] = (1 - 2 * (x * x + y * y)) * sz;
    out[to + 11] = 0;
    out[to + 12] = pose[at];
    out[to + 13] = pose[at + 1];
    out[to + 14] = pose[at + 2];
    out[to + 15] = 1;
}

/** a × b, column-major, each from its own place on; `out` may be neither's. */
function multiply(a: Float32Array, at: number, b: Float32Array, bt: number, out: Float32Array, to: number): void {
    for (let c = 0; c < 16; c += 4) {
        const x = b[bt + c], y = b[bt + c + 1], z = b[bt + c + 2], w = b[bt + c + 3];
        for (let r = 0; r < 4; r++) out[to + c + r] = a[at + r] * x + a[at + 4 + r] * y + a[at + 8 + r] * z + a[at + 12 + r] * w;
    }
}

/** The first three rows of it. */
function multiplyRows(a: Float32Array, at: number, b: Float32Array, bt: number, out: Float32Array, to: number): void {
    for (let r = 0; r < 3; r++) {
        const x = a[at + r], y = a[at + 4 + r], z = a[at + 8 + r], w = a[at + 12 + r];
        for (let c = 0; c < 4; c++) {
            const k = bt + c * 4;
            out[to + r * 4 + c] = x * b[k] + y * b[k + 1] + z * b[k + 2] + w * b[k + 3];
        }
    }
}

const reaches = new WeakMap<ModelGeometry, { rest: Float32Array; morphs: (Float32Array | undefined)[] }>();

function boxAround(points: ArrayLike<number>): Float32Array {
    const out = Float32Array.from([Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]);
    for (let i = 0; i < points.length; i++) {
        const c = i % 3;
        out[c] = Math.min(out[c], points[i]);
        out[3 + c] = Math.max(out[3 + c], points[i]);
    }
    return out;
}

/** The box its vertices are in once its morph targets, by weight, and then its joints have moved them; none where nothing does. */
function movedBox({ geometry, jointBounds }: ModelPart["primitive"], joints: Float32Array | undefined, weights: ArrayLike<number>): Float32Array | undefined {
    const skinned = joints !== undefined && jointBounds !== undefined;
    if (!geometry.morphs?.length) return skinned ? boxOf(joints, jointBounds) : undefined;
    let known = reaches.get(geometry);
    if (!known) reaches.set(geometry, known = { rest: boxAround(geometry.position), morphs: geometry.morphs.map((m) => m.position && boxAround(m.position)) });
    const moved = new Float32Array(6);
    known.morphs.forEach((m, i) => {
        const w = weights[i] ?? 0;
        if (m && w !== 0) for (let c = 0; c < 3; c++) {
            moved[c] += Math.min(w * m[c], w * m[3 + c]);
            moved[3 + c] += Math.max(w * m[c], w * m[3 + c]);
        }
    });
    return skinned ? boxOf(joints, jointBounds.map((v, i) => v + moved[i % 6])) : known.rest.map((v, i) => v + moved[i]);
}

/** The box joints' own boxes fill once moved. */
function boxOf(joints: Float32Array, boxes: Float32Array): Float32Array | undefined {
    const out = Float32Array.from([Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]);
    const count = Math.min(joints.length / 12, boxes.length / 6);
    for (let j = 0; j < count; j++) {
        const b = j * 6, m = j * 12;
        if (boxes[b] > boxes[b + 3]) continue;
        for (let row = 0; row < 3; row++) {
            let center = joints[m + row * 4 + 3], extent = 0;
            for (let col = 0; col < 3; col++) {
                const k = joints[m + row * 4 + col];
                center += (k * (boxes[b + col] + boxes[b + 3 + col])) / 2;
                extent += (Math.abs(k) * (boxes[b + 3 + col] - boxes[b + col])) / 2;
            }
            out[row] = Math.min(out[row], center - extent);
            out[3 + row] = Math.max(out[3 + row], center + extent);
        }
    }
    return out[0] <= out[3] ? out : undefined;
}
