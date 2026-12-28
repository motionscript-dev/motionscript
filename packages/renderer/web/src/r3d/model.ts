// A glTF file posed at a time: what a `model` op draws, part by part.

import { partMaterial3D, type BufferGeometry3D, type Material3D, type MaterialParts3D, type ModelAnimation3D } from "@motionscript/core";
import { compose, type ModelChannel, type ModelFile, type ModelGeometry, type ModelPrimitive } from "./gltf";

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
    const pose = file.nodes.map((n) => ({ translation: n.position, rotation: n.rotation, scale: n.scale, weights: n.weights ?? (n.mesh === undefined ? undefined : file.meshes[n.mesh].weights) }));
    blend(file, animations, pose);

    const world = worldOf(file, pose);
    const units = unitsOf(file);
    const skins = new Map<number, Float32Array>();
    const jointsOf = (index: number): Float32Array => {
        let out = skins.get(index);
        if (!out) {
            const { joints, inverse } = file.skins[index];
            skins.set(index, (out = new Float32Array(joints.length * 12)));
            joints.forEach((node, j) => {
                const m = jointAt(world, node, inverse, j);
                for (let row = 0; row < 3; row++) for (let col = 0; col < 4; col++) out![j * 12 + row * 4 + col] = m[col * 4 + row];
            });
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
                for (let k = 0; k < matrices.length; k += 16) multiply(placed, node.instances.subarray(k, k + 16), matrices.subarray(k, k + 16));
            }
            const count = primitive.geometry.morphs?.length ?? 0;
            const given = pose[i].weights ?? [];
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
function worldOf(file: ModelFile, pose: readonly Pick<Pose, "translation" | "rotation" | "scale">[]): Float32Array {
    const world = new Float32Array(file.nodes.length * 16);
    const local = new Float32Array(16);
    for (const i of file.order) {
        compose(pose[i].translation, pose[i].rotation, pose[i].scale, local);
        const parent = file.nodes[i].parent;
        multiply(parent < 0 ? IDENTITY : world.subarray(parent * 16, parent * 16 + 16), local, world.subarray(i * 16, i * 16 + 16));
    }
    return world;
}

const scratch = new Float32Array(16);

function jointAt(world: Float32Array, node: number, inverse: Float32Array, j: number): Float32Array {
    multiply(world.subarray(node * 16, node * 16 + 16), inverse.subarray(j * 16, j * 16 + 16), scratch);
    return scratch;
}

type Unit = readonly [number, number, number];
const fileUnits = new WeakMap<ModelFile, { nodes: Unit[]; skins: Unit[] }>();

/** The scale of every node of a file at rest, and of every skin: what its joints do to a vertex, taken together. */
function unitsOf(file: ModelFile): { nodes: Unit[]; skins: Unit[] } {
    let units = fileUnits.get(file);
    if (!units) {
        const world = worldOf(file, file.nodes.map((n) => ({ translation: n.position, rotation: n.rotation, scale: n.scale })));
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
        type: "buffer", staticData: true, position: all((g) => g.position, 3)!, index: Uint32Array.from(index),
        ...(normal ? { normal } : { computeNormals: true }),
        uv: all((g) => g.uv, 2), color: list.every((g) => g.color) ? all((g) => g.color, 3) : undefined,
    };
}

type Pose = { translation: ArrayLike<number>; rotation: ArrayLike<number>; scale: ArrayLike<number>; weights: ArrayLike<number> | undefined };

/** Mixes the clips by weight, over the rest pose where they don't add up to one. */
function blend(file: ModelFile, animations: readonly ModelAnimation3D[], pose: Pose[]): void {
    const mixed = new Map<string, { channel: ModelChannel; value: Float32Array; total: number }>();
    for (const a of animations) {
        const weight = a.weight ?? 1;
        const clip = typeof a.clip === "string" ? file.clips.find((c) => c.name === a.clip) : file.clips[a.clip ?? 0];
        if (!clip || !(weight > 0)) continue;
        const time = clip.duration > 0 && Number.isFinite(a.time) ? ((a.time % clip.duration) + clip.duration) % clip.duration : 0;
        for (const channel of clip.channels) {
            const value = sample(channel, time);
            const key = `${channel.node}|${channel.path}`;
            const had = mixed.get(key);
            if (!had) mixed.set(key, { channel, value, total: weight });
            else {
                had.total += weight;
                had.value = mix(channel.path, had.value, value, weight / had.total);
            }
        }
    }
    for (const { channel, value, total } of mixed.values()) {
        const at = pose[channel.node], rest = at[channel.path];
        at[channel.path] = total >= 1 || !rest ? value : mix(channel.path, Float32Array.from(rest), value, total);
    }
}

function mix(path: ModelChannel["path"], a: Float32Array, b: Float32Array, t: number): Float32Array {
    if (path === "rotation") return slerp(a, b, t);
    return a.map((v, i) => v + ((b[i] ?? v) - v) * t);
}

function slerp(a: ArrayLike<number>, b: ArrayLike<number>, t: number): Float32Array {
    let dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
    const sign = dot < 0 ? -1 : 1;
    dot = Math.abs(dot);
    let ka = 1 - t, kb = t;
    if (dot < 0.9995) {
        const angle = Math.acos(dot), s = Math.sin(angle);
        ka = Math.sin((1 - t) * angle) / s;
        kb = Math.sin(t * angle) / s;
    }
    const out = Float32Array.from({ length: 4 }, (_, i) => a[i] * ka + b[i] * kb * sign);
    const length = Math.hypot(...out) || 1;
    return out.map((v) => v / length);
}

function sample(c: ModelChannel, time: number): Float32Array {
    const { times, values, interpolation } = c;
    const cubic = interpolation === "CUBICSPLINE";
    const width = values.length / times.length / (cubic ? 3 : 1);
    const value = (key: number, part = 1) => values.subarray((cubic ? key * 3 + part : key) * width, (cubic ? key * 3 + part : key) * width + width);
    const last = times.length - 1;
    if (last < 0) return new Float32Array(width || 0);
    if (time <= times[0]) return Float32Array.from(value(0));
    if (time >= times[last]) return Float32Array.from(value(last));
    let lo = 0, hi = last;
    while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (times[mid] <= time) lo = mid;
        else hi = mid;
    }
    if (interpolation === "STEP") return Float32Array.from(value(lo));
    const span = times[hi] - times[lo], t = (time - times[lo]) / span;
    if (cubic) {
        const t2 = t * t, t3 = t2 * t;
        const p0 = value(lo), m0 = value(lo, 2), p1 = value(hi), m1 = value(hi, 0);
        const out = Float32Array.from({ length: width }, (_, i) =>
            (2 * t3 - 3 * t2 + 1) * p0[i] + (t3 - 2 * t2 + t) * span * m0[i] + (-2 * t3 + 3 * t2) * p1[i] + (t3 - t2) * span * m1[i]);
        if (c.path !== "rotation") return out;
        const length = Math.hypot(...out) || 1;
        return out.map((v) => v / length);
    }
    return mix(c.path, Float32Array.from(value(lo)), value(hi), t);
}

/** a × b, column-major. */
function multiply(a: ArrayLike<number>, b: ArrayLike<number>, out: Float32Array): void {
    for (let c = 0; c < 4; c++) {
        const x = b[c * 4], y = b[c * 4 + 1], z = b[c * 4 + 2], w = b[c * 4 + 3];
        for (let r = 0; r < 4; r++) out[c * 4 + r] = a[r] * x + a[4 + r] * y + a[8 + r] * z + a[12 + r] * w;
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
function movedBox({ geometry, jointBounds }: ModelPart["primitive"], joints: Float32Array | undefined, weights: readonly number[]): Float32Array | undefined {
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
