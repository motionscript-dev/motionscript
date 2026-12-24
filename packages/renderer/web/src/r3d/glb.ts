// A recorded scene's meshes as a GLB file: every part of a mesh with its own material, for another 3D program.

import {
    evaluateParametric, identity4, multiply4, parseColor, solidOf, transformMatrix4,
    type BufferGeometry3D, type Color, type Geometry3D, type Material3D, type Matrix4, type Scene3D, type Solid,
} from "@motionscript/core";
import { meshMaterials } from "./solids";

export interface GlbOptions {
    /** Places in `scene.ops()` to leave out. */
    omit?: ReadonlySet<number>;
    /** The mesh of a solid. */
    solid(solid: Solid, node: string): BufferGeometry3D | null;
}

export interface GlbFile {
    bytes: Uint8Array;
    /** What of the scene is not in it, in words. */
    left: string[];
}

type Json = Record<string, unknown>;

export function glbOf(scene: Scene3D, { omit, solid }: GlbOptions): GlbFile {
    const out = new Glb();
    const left = new Set<string>();
    const scopes: { matrix: Matrix4; visible: boolean; id: string }[] = [{ matrix: identity4(), visible: true, id: "" }];
    scene.ops().forEach((op, index) => {
        const scope = scopes[scopes.length - 1];
        if (op.kind === "push") {
            scopes.push({ matrix: multiply4(scope.matrix, transformMatrix4(op.transform, scope.matrix)), visible: scope.visible && op.transform?.visible !== false, id: op.transform?.key ?? scope.id });
            return;
        }
        if (op.kind === "pop") {
            if (scopes.length > 1) scopes.pop();
            return;
        }
        if (op.kind === "camera" || op.kind === "light" || !scope.visible || op.transform?.visible === false || omit?.has(index)) return;
        if (op.kind !== "mesh" && op.kind !== "instances") {
            left.add(op.kind === "model" ? `the model file "${op.src}"` : op.kind === "volume" ? "a volume" : op.kind === "line" ? "lines" : op.kind === "sprite" ? "sprites" : op.kind);
            return;
        }
        const g = buffersOf(op.geometry, (s) => solid(s, scope.id));
        if (!g) {
            left.add(op.geometry.type === "solid" ? "a solid that could not be built" : `${op.geometry.type} geometry`);
            return;
        }
        const { base, parts } = meshMaterials(op.geometry, op.material, op.parts);
        const mesh = out.mesh(g, base, new Map(parts), left);
        if (mesh === null) return;
        const world = multiply4(scope.matrix, transformMatrix4(op.transform, scope.matrix));
        const places = op.kind === "mesh" ? [world] : op.instances.map((t) => multiply4(world, transformMatrix4(t, null)));
        for (const at of places) out.node(scope.id || "mesh", mesh, at);
    });
    return { bytes: out.bytes(), left: [...left] };
}

function buffersOf(g: Geometry3D, solid: (s: Solid) => BufferGeometry3D | null): BufferGeometry3D | null {
    if (g.type === "buffer") return g;
    if (g.type === "solid") return solid(solidOf(g));
    return g.type === "parametric" ? evaluateParametric(g) : null;
}

const FLOAT = 5126, UINT = 5125;

class Glb {
    private chunks: Uint8Array[] = [];
    private size = 0;
    private views: Json[] = [];
    private accessors: Json[] = [];
    private meshes: Json[] = [];
    private nodes: Json[] = [];
    private materials: Json[] = [];
    private extensions = new Set<string>();
    private known = new Map<string, number>();
    private made = new Map<BufferGeometry3D, Map<string, number>>();
    private attributes = new Map<BufferGeometry3D, { attributes: Json; index: Uint32Array; view: number }>();

    /** `null` where nothing of it shows. */
    mesh(g: BufferGeometry3D, base: Material3D, parts: ReadonlyMap<string, Material3D>, left: Set<string>): number | null {
        const count = Math.floor(g.position.length / 3);
        if (count === 0) return null;
        let of = this.attributes.get(g);
        if (!of) {
            const attributes: Json = { POSITION: this.floats(g.position, 3, true) };
            if (g.normal) attributes.NORMAL = this.floats(g.normal, 3);
            // glTF counts v downwards.
            if (g.uv) attributes.TEXCOORD_0 = this.floats(Float32Array.from(g.uv, (v, i) => (i % 2 ? 1 - v : v)), 2);
            const index = g.index ? Uint32Array.from(g.index) : Uint32Array.from({ length: count }, (_, i) => i);
            this.attributes.set(g, (of = { attributes, index, view: this.view(index, 34963) }));
        }
        const { attributes, index, view } = of;
        const groups = partRuns(g.parts ?? [], index.length);
        const primitives = groups.flatMap(({ name, start, count: n }) => {
            const m = parts.get(name) ?? base;
            if (n === 0 || m.visible === false || m.type === "shadow") return [];
            this.accessors.push({ bufferView: view, byteOffset: start * 4, componentType: UINT, count: n, type: "SCALAR" });
            return [{ attributes, indices: this.accessors.length - 1, material: this.material(m, name, left) }];
        });
        if (primitives.length === 0) return null;
        const key = primitives.map((p) => p.material).join();
        const same = this.made.get(g) ?? new Map<string, number>();
        this.made.set(g, same);
        if (!same.has(key)) same.set(key, this.meshes.push({ primitives }) - 1);
        return same.get(key)!;
    }

    node(name: string, mesh: number, matrix: Matrix4): void {
        this.nodes.push({ name, mesh, matrix: [...matrix] });
    }

    private material(given: Material3D, name: string, left: Set<string>): number {
        const m = given as unknown as Record<string, unknown>;
        const n = (key: string, unset = 0) => (typeof m[key] === "number" ? (m[key] as number) : unset);
        const [r, g, b, a] = linear(m.color as Color | undefined);
        const opacity = a * n("opacity", 1);
        const extensions: Json = {};
        const lit = m.type === "standard" || m.type === "physical";
        if (m.type === "basic") extensions.KHR_materials_unlit = {};
        const of: Json = {
            ...(name && { name }),
            pbrMetallicRoughness: { baseColorFactor: [r, g, b, opacity], metallicFactor: lit ? n("metalness") : 0, roughnessFactor: lit ? n("roughness", 1) : 1 },
            ...(opacity < 1 && { alphaMode: "BLEND" }),
            ...(m.faces === "both" && { doubleSided: true }),
        };
        if (m.emission !== undefined) {
            const [er, eg, eb] = linear(m.emission as Color);
            of.emissiveFactor = [er, eg, eb];
            const strength = n("emissionStrength", 1);
            if (strength !== 1) extensions.KHR_materials_emissive_strength = { emissiveStrength: strength };
        }
        if (m.type === "physical") {
            if (n("transmission") > 0) extensions.KHR_materials_transmission = { transmissionFactor: n("transmission") };
            if (n("clearcoat") > 0) extensions.KHR_materials_clearcoat = { clearcoatFactor: n("clearcoat"), clearcoatRoughnessFactor: n("clearcoatRoughness") };
            if (m.ior !== undefined) extensions.KHR_materials_ior = { ior: m.ior };
        }
        if (Object.keys(extensions).length > 0) of.extensions = extensions;
        if (Object.keys(m).some((k) => /map$/i.test(k) && m[k] !== undefined)) left.add("the pictures on its materials");
        if (Array.isArray(m.layers) && m.layers.length > 0) left.add("the layers of its materials");
        if (m.type === "shader") left.add("shader materials, which are plain here");
        const key = JSON.stringify(of);
        const known = this.known.get(key);
        if (known !== undefined) return known;
        for (const used of Object.keys(extensions)) this.extensions.add(used);
        const id = this.materials.push(of) - 1;
        this.known.set(key, id);
        return id;
    }

    private floats(values: ArrayLike<number>, size: 2 | 3, bounded = false): number {
        const data = Float32Array.from(values);
        const accessor: Json = { bufferView: this.view(data, 34962), componentType: FLOAT, count: Math.floor(data.length / size), type: `VEC${size}` };
        if (bounded) {
            const min = Array<number>(size).fill(Infinity), max = Array<number>(size).fill(-Infinity);
            data.forEach((v, i) => {
                min[i % size] = Math.min(min[i % size], v);
                max[i % size] = Math.max(max[i % size], v);
            });
            Object.assign(accessor, { min, max });
        }
        return this.accessors.push(accessor) - 1;
    }

    private view(data: Float32Array | Uint32Array, target: number): number {
        this.chunks.push(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
        this.views.push({ buffer: 0, byteOffset: this.size, byteLength: data.byteLength, target });
        this.size += data.byteLength;
        return this.views.length - 1;
    }

    bytes(): Uint8Array {
        const some = (name: string, list: readonly unknown[]) => (list.length > 0 ? { [name]: list } : {});
        const json = new TextEncoder().encode(JSON.stringify({
            asset: { version: "2.0", generator: "Motion Script" },
            scene: 0,
            scenes: [some("nodes", this.nodes.map((_, i) => i))],
            ...some("nodes", this.nodes), ...some("meshes", this.meshes), ...some("materials", this.materials), ...some("accessors", this.accessors), ...some("bufferViews", this.views),
            ...(this.size > 0 && { buffers: [{ byteLength: this.size }] }),
            ...some("extensionsUsed", [...this.extensions]),
        }));
        const padded = Math.ceil(json.length / 4) * 4;
        const out = new Uint8Array(20 + padded + (this.size > 0 ? 8 + this.size : 0));
        const view = new DataView(out.buffer);
        [0x46546c67, 2, out.length, padded, 0x4e4f534a].forEach((v, i) => view.setUint32(i * 4, v, true));
        out.fill(32, 20, 20 + padded);
        out.set(json, 20);
        if (this.size > 0) {
            let at = 20 + padded;
            view.setUint32(at, this.size, true);
            view.setUint32(at + 4, 0x004e4942, true);
            at += 8;
            for (const c of this.chunks) {
                out.set(c, at);
                at += c.length;
            }
        }
        return out;
    }
}

/** The parts in order, and what none covers as one without a name. */
function partRuns(parts: NonNullable<BufferGeometry3D["parts"]>, count: number): { name: string; start: number; count: number }[] {
    const out: { name: string; start: number; count: number }[] = [];
    const put = (name: string, start: number, end: number) => {
        if (end > start) out.push({ name, start, count: end - start });
    };
    let done = 0;
    for (const p of [...parts].sort((a, b) => a.start - b.start)) {
        const start = Math.min(p.start, count), end = Math.min(p.start + p.count, count);
        put("", done, start);
        put(p.name, start, end);
        done = Math.max(done, end);
    }
    put("", done, count);
    return out;
}

function linear(color: Color | undefined): [number, number, number, number] {
    const [r, g, b, a] = color === undefined ? [1, 1, 1, 1] : typeof color === "string" ? parseColor(color) : (color as readonly number[]);
    const of = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    return [of(r), of(g), of(b), a ?? 1];
}
