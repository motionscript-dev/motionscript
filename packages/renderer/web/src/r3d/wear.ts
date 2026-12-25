// Edges that wear and creases that gather dirt: where a mesh bends, measured by the modeler for a material that has layers
// there, on whatever mesh that is on. The mesh gets the vertices it takes to say it, along its bends alone.

import type { BufferGeometry3D, WearWidths3D } from "@motionscript/core";
import type { ModelGeometry } from "./gltf";
import type { MeshToWear, RawWorn, WearMesh } from "./modeler";
import { thinned } from "./thin";

/** The most triangles it adds to a mesh, and to one that is scattered, times how many there are of it, from near to far. */
export const MOST_WORN = 150_000;
export const MOST_WORN_COPIES = [1000, 200, 100] as const;

/** A mesh that says where it bends: per vertex out and in, each measured within twice its width. */
export interface WornGeometry extends ModelGeometry {
    wear: {
        /** In the mesh's own units. */
        widths: WearWidths3D;
        values: Float32Array;
        /** How many vertices it had, and for each triangle it had how many there are now up to its end. */
        own: number;
        ends: Uint32Array;
    };
}

/** The widths to measure a mesh for, whose unit is so many metres. In steps, as a mesh is measured anew at each: a shader makes them less. */
export function wearAt({ edges, creases }: WearWidths3D, unit = 1): WearWidths3D {
    const step = (width: number) => (width > 0 && unit > 0 ? 2 ** (Math.ceil(2 * Math.log2(width / unit) - 1e-3) / 2) : 0);
    return { edges: step(edges), creases: step(creases) };
}

/** How long a unit is on the whole that isn't as long along each axis. */
export const unitOf = (unit: readonly number[]) => Math.cbrt(Math.abs(unit[0] * unit[1] * unit[2])) || 1;

/**
 * How far around each point of a mesh to look: twice the width, as from an edge to there how much it bends falls in a straight line.
 * No edge is wider than a twentieth of the mesh's middle side (`MOST_EDGE` in renderer/stack.rs). Self-contained, as the worker gets it as text.
 */
export function radiiFor(positions: Float32Array, { edges, creases }: WearWidths3D): [number, number] {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < positions.length; i++) {
        lo[i % 3] = Math.min(lo[i % 3], positions[i]);
        hi[i % 3] = Math.max(hi[i % 3], positions[i]);
    }
    const middle = hi.map((v, k) => v - lo[k]).sort((a, b) => a - b)[1];
    return [2 * (middle >= 0 ? Math.min(edges, 0.05 * middle) : edges), 2 * creases];
}

export const fitted = (positions: Float32Array, widths: WearWidths3D): WearWidths3D => {
    const [edges, creases] = radiiFor(positions, widths);
    return { edges: edges / 2, creases: creases / 2 };
};

/** Where `mesh` bends, in at most so many triangles more than it has: measured in more, most of which aren't needed. */
export function measured(mesh: MeshToWear, widths: WearWidths3D, most: number, wear: WearMesh): RawWorn | null {
    const looked = (room: number) => {
        const raw = wear(mesh, radiiFor(mesh.positions, widths), room);
        return raw && thinned(mesh, raw);
    };
    const raw = looked(Math.min(MOST_WORN, 16 * most));
    return raw && (raw.indices.length - mesh.indices.length) / 3 > most ? looked(most) : raw;
}

const floats = (a: ArrayLike<number>) => (a instanceof Float32Array ? a : Float32Array.from(a));

/** `g` in the arrays the modeler reads. One that says nothing of its normals has the renderer's. */
export function toWear(g: BufferGeometry3D): MeshToWear {
    const n = Math.floor(g.position.length / 3);
    const positions = floats(g.position).subarray(0, n * 3);
    const indices = g.index ? Uint32Array.from(g.index) : Uint32Array.from({ length: n - (n % 3) }, (_, i) => i);
    return { positions, indices, normals: g.normal ? floats(g.normal).subarray(0, n * 3) : normalsOf(positions, indices, g.index !== undefined) };
}

/** As `MeshData::compute_normals` (crates/render3d/src/geometry.rs) makes them. */
function normalsOf(p: Float32Array, indices: Uint32Array, shared: boolean): Float32Array {
    const out = new Float32Array(p.length);
    for (let t = 0; t + 2 < indices.length; t += 3) {
        const [a, b, c] = [indices[t] * 3, indices[t + 1] * 3, indices[t + 2] * 3];
        if (Math.max(a, b, c) >= p.length) continue;
        const [ux, uy, uz, vx, vy, vz] = [p[c] - p[b], p[c + 1] - p[b + 1], p[c + 2] - p[b + 2], p[a] - p[b], p[a + 1] - p[b + 1], p[a + 2] - p[b + 2]];
        const n = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
        for (const o of [a, b, c]) for (let k = 0; k < 3; k++) out[o + k] = shared ? out[o + k] + n[k] : n[k];
    }
    for (let i = 0; i < out.length; i += 3) unit(out, i);
    return out;
}

function unit(v: Float32Array, i: number): void {
    const l = Math.sqrt(v[i] * v[i] + v[i + 1] * v[i + 1] + v[i + 2] * v[i + 2]);
    if (l > 0) for (let k = 0; k < 3; k++) v[i + k] /= l;
}

/** `g` cut as `raw` says, with all else it has for each vertex in the new ones too. */
export function wornGeometry(g: ModelGeometry, { normals }: MeshToWear, raw: RawWorn, widths: WearWidths3D): WornGeometry {
    const own = Math.floor(g.position.length / 3), added = raw.added.length / 3;
    const { between, shares } = raw;
    const mixed = (list: ArrayLike<number>, width: number, directions = false): Float32Array => {
        const out = new Float32Array((own + added) * width);
        for (let i = 0; i < own * width; i++) out[i] = list[i] ?? 0;
        for (let i = 0; i < added; i++) {
            const at = (own + i) * width, k = i * 3;
            for (let c = 0; c < width; c++) out[at + c] = list[between[k] * width + c] * shares[k] + list[between[k + 1] * width + c] * shares[k + 1] + list[between[k + 2] * width + c] * shares[k + 2];
            if (directions) unit(out, at);
        }
        return out;
    };
    const position = new Float32Array((own + added) * 3);
    position.set(floats(g.position).subarray(0, own * 3));
    position.set(raw.added, own * 3);
    const end = (index: number) => (index < 3 ? 0 : raw.ends[Math.min(Math.floor(index / 3), raw.ends.length) - 1] * 3);
    const { computeNormals, ...rest } = g;
    return {
        ...rest,
        position,
        ...((g.normal || computeNormals) && { normal: mixed(normals, 3, true) }),
        ...(g.uv && { uv: mixed(g.uv, 2) }),
        ...(g.color && { color: mixed(g.color, 3) }),
        index: raw.indices,
        ...(g.parts && { parts: g.parts.map((p) => ({ ...p, start: end(p.start), count: end(p.start + p.count) - end(p.start) })) }),
        ...(g.skin && { skin: skinOf(g.skin, own, raw) }),
        ...(g.morphs && { morphs: g.morphs.map((m) => ({ position: m.position && mixed(m.position, 3), normal: m.normal && mixed(m.normal, 3) })) }),
        wear: { widths: fitted(position.subarray(0, own * 3), widths), values: raw.wear, own, ends: raw.ends },
    };
}

/** The four joints that move a new vertex the most, of all that move those it lies between. */
function skinOf({ joints, weights }: NonNullable<ModelGeometry["skin"]>, own: number, { between, shares }: RawWorn): NonNullable<ModelGeometry["skin"]> {
    const added = between.length / 3;
    const out = { joints: new Uint16Array((own + added) * 4), weights: new Float32Array((own + added) * 4) };
    out.joints.set(joints.subarray(0, own * 4));
    out.weights.set(weights.subarray(0, own * 4));
    const pull = new Map<number, number>();
    for (let i = 0; i < added; i++) {
        pull.clear();
        for (let c = 0; c < 3; c++) for (let j = 0; j < 4; j++) {
            const at = between[i * 3 + c] * 4 + j, much = weights[at] * shares[i * 3 + c];
            if (much > 0) pull.set(joints[at], (pull.get(joints[at]) ?? 0) + much);
        }
        const most = [...pull].sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, 4), all = most.reduce((sum, [, w]) => sum + w, 0);
        most.forEach(([joint, w], j) => {
            out.joints[(own + i) * 4 + j] = joint;
            out.weights[(own + i) * 4 + j] = w / all;
        });
    }
    return out;
}

/** What there is to say of a mesh that wears, for `material.layers`. */
export function wearNote(raw: RawWorn | null, triangles: number, { edges, creases }: WearWidths3D): string | null {
    const count = Math.round(triangles).toLocaleString("en-US");
    if (!raw) return `its \`"edges"\` and \`"creases"\` are left out, as it has ${count} triangles, too many to look for them. Use a simpler mesh.`;
    if (raw.full) return null;
    const width = Math.min(...[edges, creases].filter((v) => v > 0));
    return `it has more edges and creases than can be followed as finely as a \`width\` of about ${+width.toPrecision(2)} takes, so what lies on them is wider and blurrier than it says. Give the layer a larger \`width\`, or the shape fewer edges.`;
}

const said = (g: BufferGeometry3D) => [g.position, g.normal, g.uv, g.color, g.index, g.parts, (g as ModelGeometry).skin, (g as ModelGeometry).morphs, (g as { revision?: number }).revision];
/** As many meshes that may change from frame to frame. */
const CHANGING = 16;

/** The meshes that were measured, for as long as what they are of is there. */
export class WornMeshes {
    private readonly still = new WeakMap<object, { of: unknown[]; by: Map<string, Made> }>();
    private readonly moving = new Map<string, { mesh: MeshToWear; raw: RawWorn | null }>();

    of(g: ModelGeometry, widths: WearWidths3D, most: number, wear: WearMesh): Made {
        const how = `${widths.edges},${widths.creases},${most}`;
        const make = (mesh: MeshToWear, raw: RawWorn | null): Made => ({
            mesh: raw ? wornGeometry(g, mesh, raw, widths) : g,
            note: wearNote(raw, mesh.indices.length / 3, fitted(mesh.positions, widths)),
        });
        const vouched = g.staticData === true || (g as { revision?: number }).revision !== undefined;
        if (!vouched) {
            const mesh = toWear(g), key = `${how}|${contentOf(mesh)}`;
            const known = this.moving.get(key) ?? { mesh, raw: measured(mesh, widths, most, wear) };
            this.moving.delete(key);
            this.moving.set(key, known);
            if (this.moving.size > CHANGING) this.moving.delete(this.moving.keys().next().value!);
            return make(known.mesh, known.raw);
        }
        const of = said(g);
        let known = this.still.get(g.position as object);
        if (!known || known.of.some((v, i) => v !== of[i])) this.still.set(g.position as object, (known = { of, by: new Map() }));
        let made = known.by.get(how);
        if (!made) {
            const mesh = toWear(g);
            known.by.set(how, (made = make(mesh, measured(mesh, widths, most, wear))));
        }
        return made;
    }
}

interface Made {
    mesh: ModelGeometry;
    note: string | null;
}

function contentOf({ positions, normals, indices }: MeshToWear): string {
    let h = 0x811c9dc5, k = 0x9e3779b9;
    for (const list of [positions, normals, indices]) {
        const words = new Uint32Array(list.buffer, list.byteOffset, list.length);
        for (let i = 0; i < words.length; i++) {
            h = Math.imul(h ^ words[i], 0x01000193);
            k = Math.imul(k ^ (words[i] >>> 7), 0x85ebca6b) + h | 0;
        }
    }
    return `${positions.length}#${indices.length}#${h >>> 0}#${k >>> 0}`;
}
