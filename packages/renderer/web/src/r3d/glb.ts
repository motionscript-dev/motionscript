// A recorded scene's meshes as a GLB file: every part of a mesh with its own material, for another 3D program.

import {
    evaluateParametric, identity4, isLitMaterial3D, isNoiseTexture3D, multiply4, parseColor, partMaterial3D, resolveLitMaterial3D, solidOf, transformMatrix4,
    type BufferGeometry3D, type Color, type Geometry3D, type LitMaterial3D, type Material3D, type MaterialCommon3D, type MaterialPlacement3D, type Matrix4,
    type ResolvedLitMaterial3D, type Scene3D, type Solid, type Texture3D,
} from "@motionscript/core";
import { encoded, pack, pixelsOf, placedUvs, readable, type GlbHost, type Pixels as PixelData, type Readable } from "./glb-pictures";

export interface GlbOptions {
    /** Places in `scene.ops()` to leave out. */
    omit?: ReadonlySet<number>;
    /** The mesh of a solid. */
    solid(solid: Solid, node: string): BufferGeometry3D | null;
    /** Reads and writes pictures. Without it the file has none. */
    pictures?: GlbHost;
}

export interface GlbFile {
    bytes: Uint8Array;
    /** What of the scene is not in it, in words. */
    left: string[];
}

type Json = Record<string, unknown>;

export function glbOf(scene: Scene3D, { omit, solid, pictures }: GlbOptions): GlbFile {
    const out = new Glb(pictures);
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
        const parts = new Map(Object.entries(op.parts ?? {}).map(([name, part]) => [name, partMaterial3D(op.material, part)]));
        const mesh = out.mesh(g, op.material, parts, left);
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
const WRAPS = { clamp: 33071, repeat: 10497, mirror: 33648 } as const;

/** A material's pictures as glTF names them, and where they all lie; null where there are none. */
interface Pictures {
    place: MaterialPlacement3D | null;
    color?: Json;
    normal?: Json;
    emission?: Json;
    metalRough?: Json;
    occlusion?: Json;
    brushed?: Json;
    film?: Json;
}

class Glb {
    constructor(private readonly host?: GlbHost) {}

    private chunks: Uint8Array[] = [];
    private size = 0;
    private views: Json[] = [];
    private accessors: Json[] = [];
    private meshes: Json[] = [];
    private nodes: Json[] = [];
    private materials: Json[] = [];
    private extensions = new Set<string>();
    private known = new Map<string, number>();
    private images: Json[] = [];
    private samplers: Json[] = [];
    private textures: Json[] = [];
    /** By what is in them and how. */
    private pictures = new Map<string, number>();
    private ids = new Map<unknown, number>();
    private made = new Map<BufferGeometry3D, Map<string, number>>();
    private attributes = new Map<BufferGeometry3D, { attributes: Json; index: Uint32Array; view: number; placed: Map<string, number> }>();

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
            this.attributes.set(g, (of = { attributes, index, view: this.view(index, 34963), placed: new Map() }));
        }
        const { attributes, index, view, placed } = of;
        const groups = partRuns(g.parts ?? [], index.length);
        const primitives = groups.flatMap(({ name, start, count: n }) => {
            const m = parts.get(name) ?? base;
            if (n === 0 || m.visible === false || m.type === "shadow") return [];
            this.accessors.push({ bufferView: view, byteOffset: start * 4, componentType: UINT, count: n, type: "SCALAR" });
            const indices = this.accessors.length - 1;
            const { material, place } = this.material(m, name, left, g.uv !== undefined);
            if (!place) return [{ attributes, indices, material }];
            const key = JSON.stringify(place);
            if (!placed.has(key)) placed.set(key, this.floats(placedUvs(g, index, place, this.host!), 2));
            return [{ attributes: { ...attributes, TEXCOORD_0: placed.get(key) }, indices, material }];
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

    /** Its number, and where its pictures lie if it has any. */
    private material(given: Material3D, name: string, left: Set<string>, hasUvs: boolean): { material: number; place: MaterialPlacement3D | null } {
        const { json, place } = isLitMaterial3D(given) ? this.lit(given, left, hasUvs) : { json: plain(given, left), place: null };
        const of: Json = { ...(name && { name }), ...json };
        const key = JSON.stringify(of);
        const known = this.known.get(key);
        if (known !== undefined) return { material: known, place };
        for (const used of Object.keys((of.extensions ?? {}) as Json)) this.extensions.add(used);
        const id = this.materials.push(of) - 1;
        this.known.set(key, id);
        return { material: id, place };
    }

    /** Every group of a lit material that glTF has a word for. */
    private lit(given: LitMaterial3D, left: Set<string>, hasUvs: boolean): { json: Json; place: MaterialPlacement3D | null } {
        const m = resolveLitMaterial3D(given);
        const { coat, sheen, glass, brushed, film } = m;
        const lit = m.shading !== "unlit";
        const extensions: Json = {};
        const [r, g, b, a] = linear(m.color);
        const opacity = a * (m.opacity ?? 1);
        // A thin pane takes the whole tint, for which glTF has no volume.
        const pane = lit && glass.amount > 0 && glass.thickness === 0 && glass.tint !== undefined ? linear(glass.tint) : [1, 1, 1];
        const maps = this.maps(m, left, hasUvs);
        const pbr: Json = { baseColorFactor: [r * pane[0], g * pane[1], b * pane[2], opacity], metallicFactor: lit ? m.metalness : 0, roughnessFactor: lit ? m.roughness : 1 };
        if (maps.color) pbr.baseColorTexture = maps.color;
        if (lit && maps.metalRough) pbr.metallicRoughnessTexture = maps.metalRough;
        const out: Json = { pbrMetallicRoughness: pbr, ...surfaceOf(given, opacity < 1 || (m.maps.opacity !== undefined && !given.alphaTest), left) };
        if (!lit) extensions.KHR_materials_unlit = {};
        else {
            if (maps.normal) out.normalTexture = { ...maps.normal, scale: m.relief.normal };
            if (maps.occlusion) out.occlusionTexture = { ...maps.occlusion, strength: m.relief.occlusion };
            if (m.emission !== undefined) {
                if (maps.emission) out.emissiveTexture = maps.emission;
                out.emissiveFactor = linear(m.emission).slice(0, 3);
                if (m.emissionStrength !== 1) extensions.KHR_materials_emissive_strength = { emissiveStrength: m.emissionStrength };
            }
            if (m.ior !== 1.5) extensions.KHR_materials_ior = { ior: m.ior };
            if (coat.amount > 0) extensions.KHR_materials_clearcoat = { clearcoatFactor: coat.amount, clearcoatRoughnessFactor: coat.roughness };
            if (sheen.amount > 0) extensions.KHR_materials_sheen = { sheenColorFactor: linear(sheen.color).slice(0, 3).map((c) => c * sheen.amount), sheenRoughnessFactor: sheen.roughness };
            if (glass.amount > 0) {
                extensions.KHR_materials_transmission = { transmissionFactor: glass.amount };
                if (glass.thickness > 0) extensions.KHR_materials_volume = { thicknessFactor: glass.thickness, ...(glass.tint !== undefined && { attenuationColor: linear(glass.tint).slice(0, 3), attenuationDistance: glass.tintDepth }) };
            }
            if (brushed.amount !== 0) {
                // Counted from the way u runs, which in the file is that of the pictures.
                const turn = maps.place?.rotation ?? 0;
                extensions.KHR_materials_anisotropy = { anisotropyStrength: Math.abs(brushed.amount), anisotropyRotation: ((brushed.angle - turn + (brushed.amount < 0 ? 90 : 0)) * Math.PI) / 180, ...(maps.brushed && { anisotropyTexture: maps.brushed }) };
            }
            if (film.amount > 0) extensions.KHR_materials_iridescence = { iridescenceFactor: film.amount, iridescenceIor: film.ior, iridescenceThicknessMinimum: film.thickness[0], iridescenceThicknessMaximum: film.thickness[1], ...(maps.film && { iridescenceThicknessTexture: maps.film }) };
            if (m.shading === "toon") left.add("the bands of toon shading");
            if (m.mirror.amount > 0) left.add("mirrors");
            if (m.layers.length > 0) left.add("the layers of its materials");
            if (m.environment !== 1) left.add("how much of the surroundings its materials take");
        }
        if (Object.keys(extensions).length > 0) out.extensions = extensions;
        return { json: out, place: maps.place };
    }

    /** The pictures of a material that glTF has a place for, and where they all lie. */
    private maps(m: ResolvedLitMaterial3D, left: Set<string>, hasUvs: boolean): Pictures {
        const lit = m.shading !== "unlit";
        const all: Record<string, Texture3D | undefined> = lit ? { ...m.maps, brushed: m.brushed.amount !== 0 ? m.brushed.map : undefined, film: m.film.amount > 0 ? m.film.map : undefined } : { color: m.maps.color, opacity: m.maps.opacity };
        const given = Object.entries(all).filter((e): e is [string, Texture3D] => e[1] !== undefined);
        const none = { place: null };
        if (given.length === 0) return none;
        if (given.some(([, t]) => isNoiseTexture3D(t))) left.add("noise in its materials");
        if (all.height) left.add("relief by a picture of heights");
        const pictures = given.filter(([key, t]) => key !== "height" && !isNoiseTexture3D(t));
        if (pictures.length === 0) return none;
        const { host } = this;
        if (!host || !hasUvs) {
            left.add(host ? "pictures on meshes without UVs" : "the pictures on its materials");
            return none;
        }
        if (m.placement.projection !== "uv") {
            left.add("pictures projected onto a mesh, which glTF lays by UVs");
            return none;
        }
        const of = new Map<string, Readable>();
        for (const [key, t] of pictures) {
            const read = readable(t);
            if (!read) left.add("pictures drawn as the scene is, such as gradients and surfaces");
            else if ("src" in read && !host.image(read.src)) left.add(`the picture "${read.src}", which isn't loaded`);
            else of.set(key, read);
        }
        if (of.size === 0) return none;
        const pixels = (key: string) => pixelsOf(of.get(key)!, host, key === "normal" || key === "brushed")!;
        const coloured = (key: string) => (of.get(key)!.colorSpace === "linear" ? encoded(pixels(key)) : pixels(key));
        /** A picture made of those called `keys`. */
        const texture = (keys: string[], role: string, make: () => PixelData): Json | undefined => {
            const there = keys.filter((key) => of.has(key));
            if (there.length === 0) return undefined;
            const first = of.get(there[0])!;
            const id = this.texture([role, ...keys.map((key) => (of.has(key) ? this.idOf(of.get(key)!) : "-"))].join(), first, m.wrap, make);
            return { index: id };
        };
        const colour = texture(["color", "opacity"], "color", () => {
            if (!of.has("opacity")) return coloured("color");
            const c = of.has("color") ? coloured("color") : null;
            const o = pixels("opacity");
            const alpha = pack([c ? [c, 0] : 255, c ? [c, 1] : 255, c ? [c, 2] : 255, [o, 1]]);
            if (c) {
                const own = pack([[c, 3], [o, 1], 0, 0]);
                for (let i = 0; i < own.data.length; i += 4) alpha.data[i + 3] = Math.round((own.data[i] * own.data[i + 1]) / 255);
            }
            return alpha;
        });
        const one = (key: string) => texture([key], key === "emission" ? "color" : key === "normal" || key === "brushed" ? "ways" : "data", () => (key === "emission" ? coloured(key) : pixels(key)));
        const surface = ["occlusion", "roughness", "metalness"].filter((key) => of.has(key));
        // The usual one picture for all three goes as it is.
        const shared = new Set(surface.map((key) => this.idOf(of.get(key)!))).size === 1 && surface.length === 3;
        const orm = surface.length === 0 ? undefined : shared ? one("roughness") : texture(["occlusion", "roughness", "metalness"], "orm", () =>
            pack([of.has("occlusion") ? [pixels("occlusion"), 0] : 255, of.has("roughness") ? [pixels("roughness"), 1] : 255, of.has("metalness") ? [pixels("metalness"), 2] : 255, 255]));
        return {
            place: m.placement,
            color: colour,
            normal: one("normal"), emission: one("emission"), brushed: one("brushed"), film: one("film"),
            metalRough: of.has("roughness") || of.has("metalness") ? orm : undefined,
            occlusion: of.has("occlusion") ? orm : undefined,
        };
    }

    private idOf(t: Readable): string {
        const key = "src" in t ? t.src : t.data;
        if (!this.ids.has(key)) this.ids.set(key, this.ids.size);
        return `${this.ids.get(key)}${t.flipY ?? ""}${t.colorSpace ?? ""}`;
    }

    private texture(key: string, sampled: Readable, wrap: "clamp" | "repeat", make: () => PixelData): number {
        const sampler = {
            wrapS: WRAPS[sampled.wrapS ?? wrap], wrapT: WRAPS[sampled.wrapT ?? wrap],
            magFilter: sampled.magFilter === "nearest" ? 9728 : 9729, minFilter: sampled.minFilter === "nearest" ? 9728 : 9987,
        };
        const same = JSON.stringify(sampler);
        const whole = `${key}|${same}`;
        const known = this.pictures.get(whole);
        if (known !== undefined) return known;
        let source = this.pictures.get(key);
        if (source === undefined) {
            source = this.images.push({ mimeType: "image/png", bufferView: this.view(this.host!.png(make())) }) - 1;
            this.pictures.set(key, source);
        }
        let at = this.samplers.findIndex((s) => JSON.stringify(s) === same);
        if (at < 0) at = this.samplers.push(sampler) - 1;
        const id = this.textures.push({ sampler: at, source }) - 1;
        this.pictures.set(whole, id);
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

    private view(data: Float32Array | Uint32Array | Uint8Array, target?: number): number {
        this.chunks.push(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
        this.views.push({ buffer: 0, byteOffset: this.size, byteLength: data.byteLength, ...(target && { target }) });
        const over = -data.byteLength & 3;
        if (over) this.chunks.push(new Uint8Array(over));
        this.size += data.byteLength + over;
        return this.views.length - 1;
    }

    bytes(): Uint8Array {
        const some = (name: string, list: readonly unknown[]) => (list.length > 0 ? { [name]: list } : {});
        const json = new TextEncoder().encode(JSON.stringify({
            asset: { version: "2.0", generator: "Motion Script" },
            scene: 0,
            scenes: [some("nodes", this.nodes.map((_, i) => i))],
            ...some("nodes", this.nodes), ...some("meshes", this.meshes), ...some("materials", this.materials), ...some("textures", this.textures), ...some("images", this.images), ...some("samplers", this.samplers), ...some("accessors", this.accessors), ...some("bufferViews", this.views),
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

/** What any surface is, whatever it is made of. */
function surfaceOf(m: MaterialCommon3D, seeThrough: boolean, left: Set<string>): Json {
    if (m.blend !== undefined && m.blend !== "normal" && m.blend !== "none") left.add("blend modes");
    if (m.wireframe) left.add("wireframes, which are whole here");
    return {
        ...((seeThrough || m.transparent) ? { alphaMode: "BLEND" } : m.alphaTest ? { alphaMode: "MASK", alphaCutoff: m.alphaTest } : {}),
        ...(m.faces === "both" && { doubleSided: true }),
    };
}

/** A surface that isn't a lit one: a program, or a view for debugging. */
function plain(m: Exclude<Material3D, LitMaterial3D>, left: Set<string>): Json {
    left.add(m.type === "surface" ? "shader materials, which are plain here" : `the "${m.type}" material, which is plain here`);
    return { pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, m.opacity ?? 1], metallicFactor: 0, roughnessFactor: 1 }, ...surfaceOf(m, (m.opacity ?? 1) < 1, left) };
}

function linear(color: Color | undefined): [number, number, number, number] {
    const [r, g, b, a] = color === undefined ? [1, 1, 1, 1] : typeof color === "string" ? parseColor(color) : (color as readonly number[]);
    const of = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    return [of(r), of(g), of(b), a ?? 1];
}
