// A recorded scene's meshes as a GLB file: every part of a mesh with its own material, for another 3D program.

import {
    evaluateParametric, identity4, isLitMaterial3D, isNoiseTexture3D, isPlain3D, multiply4, parseColor, partMaterial3D, resolveLitMaterial3D, solidOf, transformMatrix4,
    type BufferGeometry3D, type Color, type Geometry3D, type LitMaterial3D, type Material3D, type MaterialCommon3D, type MaterialPlacement3D, type Matrix4,
    type ResolvedLitMaterial3D, type Scene3D, type Solid, type Texture3D, placesOf3D,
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
        const world = multiply4(scope.matrix, transformMatrix4(op.transform, scope.matrix));
        const places = op.kind === "mesh" ? [world] : placesOf3D(op.instances).map((t) => multiply4(world, transformMatrix4(t, null)));
        const colors = (op.kind === "instances" && op.colors) || [];
        places.forEach((at, i) => {
            // Nowhere, or no wider than a line.
            if (at.some((v) => !Number.isFinite(v)) || [0, 1, 2].filter((k) => Math.hypot(...axis(at, k)) > 0).length < 2) return;
            // A node of glTF moves, turns and scales, in that order: what leans is written where it is.
            const baked = leans(at) ? at : null;
            const mesh = out.mesh(g, op.material, parts, left, baked, colors[i] === undefined ? undefined : linear(colors[i]));
            if (mesh !== null) out.node(scope.id || "mesh", mesh, baked ? null : at);
        });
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
    /** Where the colour picture lies, when not with the others: its own set of UVs. */
    colorPlace?: MaterialPlacement3D;
    color?: Json;
    normal?: Json;
    emission?: Json;
    metalRough?: Json;
    occlusion?: Json;
    brushed?: Json;
    film?: Json;
}

const BRIGHT = "how much brighter than white a colour is";
const share = (v: number) => (v > 0 ? Math.min(v, 1) : 0);

/** A mesh with nothing in it that a file may not have. */
interface Whole {
    position: Float32Array;
    normal?: Float32Array;
    uv?: Float32Array;
    color?: Float32Array;
    index: Uint32Array;
    runs: { name: string; start: number; count: number }[];
    /** Something was left out. */
    lost: boolean;
}

interface Written {
    whole: Whole;
    /** By what they are of. */
    accessors: Map<string, number>;
}

/** What the renderer draws of `g` (`MeshData::sound` in `crates/render3d/src/geometry.rs`). */
function wholeOf(g: BufferGeometry3D): Whole {
    const n = Math.floor(g.position.length / 3);
    const given = g.index ?? Uint32Array.from({ length: n }, (_, i) => i);
    const there = (i: number) => i < n && Number.isFinite(g.position[i * 3]) && Number.isFinite(g.position[i * 3 + 1]) && Number.isFinite(g.position[i * 3 + 2]);
    const index: number[] = [], runs: Whole["runs"] = [];
    let kept = 0;
    for (const { name, start, count } of partRuns(g.parts ?? [], given.length)) {
        const from = index.length;
        for (let i = Math.ceil(start / 3) * 3; i + 3 <= start + count; i += 3) {
            kept += 3;
            if (there(given[i]) && there(given[i + 1]) && there(given[i + 2])) index.push(given[i], given[i + 1], given[i + 2]);
        }
        if (index.length > from) runs.push({ name, start: from, count: index.length - from });
    }
    const first = index[0] ?? 0;
    const position = Float32Array.from({ length: n * 3 }, (_, i) => g.position[there(Math.floor(i / 3)) ? i : first * 3 + (i % 3)]);
    /** One for every point, or none. */
    const each = (of: ArrayLike<number> | undefined, size: number) => (of && of.length >= n * size ? Float32Array.from({ length: n * size }, (_, i) => (Number.isFinite(of[i]) ? of[i] : 0)) : undefined);
    const whole = { position, uv: each(g.uv, 2), color: each(g.color, 3), index: Uint32Array.from(index), runs, lost: kept !== given.length || index.length !== kept };
    const normal = each(g.normal, 3) ?? smoothNormals(position, whole.index);
    return { ...whole, normal: turnedBy(normal, null, false) };
}

/** Of the faces around each point, by their area. */
function smoothNormals(p: Float32Array, index: Uint32Array): Float32Array {
    const out = new Float32Array(p.length);
    for (let i = 0; i < index.length; i += 3) {
        const [a, b, c] = [index[i] * 3, index[i + 1] * 3, index[i + 2] * 3];
        const [ex, ey, ez, fx, fy, fz] = [p[c] - p[b], p[c + 1] - p[b + 1], p[c + 2] - p[b + 2], p[a] - p[b], p[a + 1] - p[b + 1], p[a + 2] - p[b + 2]];
        const n = [ey * fz - ez * fy, ez * fx - ex * fz, ex * fy - ey * fx];
        for (const v of [a, b, c]) for (let k = 0; k < 3; k++) out[v + k] += n[k];
    }
    return out;
}

const axis = (m: Matrix4, k: number) => [m[k * 4], m[k * 4 + 1], m[k * 4 + 2]];
const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: readonly number[], b: readonly number[]) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const determinant = (m: Matrix4) => dot(cross(axis(m, 0), axis(m, 1)), axis(m, 2));

/** Whether no turn and scale give `m`: its axes aren't square to each other, or one has no length. */
function leans(m: Matrix4): boolean {
    const [x, y, z] = [0, 1, 2].map((k) => axis(m, k));
    const [a, b, c] = [x, y, z].map((v) => Math.hypot(...v));
    return a * b * c === 0 || Math.max(Math.abs(dot(x, y)) / (a * b), Math.abs(dot(y, z)) / (b * c), Math.abs(dot(z, x)) / (c * a)) > 1e-6;
}

function moved(p: Float32Array, m: Matrix4): Float32Array {
    return p.map((_, i) => {
        const at = i - (i % 3), k = i % 3;
        return m[k] * p[at] + m[4 + k] * p[at + 1] + m[8 + k] * p[at + 2] + m[12 + k];
    });
}

/** Normals of length 1, turned as `m` turns their faces and `over` where those are seen from behind. */
function turnedBy(normals: Float32Array, m: Matrix4 | null, over: boolean): Float32Array {
    const [x, y, z] = m ? [cross(axis(m, 1), axis(m, 2)), cross(axis(m, 2), axis(m, 0)), cross(axis(m, 0), axis(m, 1))] : [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
    const way = over !== (m !== null && determinant(m) < 0) ? -1 : 1;
    const out = new Float32Array(normals.length);
    for (let i = 0; i < out.length; i += 3) {
        const n = [0, 1, 2].map((k) => way * (x[k] * normals[i] + y[k] * normals[i + 1] + z[k] * normals[i + 2]));
        const size = Math.hypot(...n);
        out.set(size > 1e-20 ? n.map((v) => v / size) : [0, 1, 0], i);
    }
    return out;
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
    private made = new Map<string, number>();
    private written = new Map<BufferGeometry3D, Written>();

    /** The mesh of `g`, or `null` where nothing of it shows. `at`: written where that puts it; `tint`: over its colours, linear. */
    mesh(g: BufferGeometry3D, base: Material3D, parts: ReadonlyMap<string, Material3D>, left: Set<string>, at: Matrix4 | null, tint?: readonly number[]): number | null {
        let of = this.written.get(g);
        if (!of) this.written.set(g, (of = { whole: wholeOf(g), accessors: new Map() }));
        const { whole, accessors } = of;
        if (whole.lost) left.add("triangles with a corner that isn't there");
        const once = (key: string, make: () => number): number => {
            if (!accessors.has(key)) accessors.set(key, make());
            return accessors.get(key)!;
        };
        const { position, normal, uv, color, index, runs } = whole;
        const where = at ? at.join() : "";
        const primitives = runs.flatMap(({ name, start, count }) => {
            const m = parts.get(name) ?? base;
            if (m.visible === false || m.type === "shadow") return [];
            const { material, place, colorPlace } = this.material(m, name, left, uv !== undefined, tint);
            const attributes: Json = { POSITION: once(`position ${where}`, () => this.floats(at ? moved(position, at) : position, 3, true)) };
            // Seen from behind only: the same turned inside out.
            const back = m.faces === "back";
            // A reader makes flat normals where a file has none.
            if (normal && !("flat" in m && m.flat)) attributes.NORMAL = once(`normal ${where} ${back}`, () => this.floats(turnedBy(normal, at, back), 3));
            // glTF counts v downwards.
            const placed = (at: MaterialPlacement3D) => once(`uv ${JSON.stringify(at)}`, () => this.floats(placedUvs({ ...g, position, normal, uv }, index, at, this.host!), 2));
            if (place) attributes.TEXCOORD_0 = placed(place);
            else if (uv) attributes.TEXCOORD_0 = once("uv", () => this.floats(Float32Array.from(uv, (v, i) => (i % 2 ? 1 - v : v)), 2));
            if (colorPlace) attributes.TEXCOORD_1 = placed(colorPlace);
            if (!isPlain3D(m) && color) {
                if (color.some((v) => v > 1)) left.add(BRIGHT);
                attributes.COLOR_0 = once("color", () => this.floats(color.map(share), 3));
            }
            const over = back !== (at !== null && determinant(at) < 0);
            const indices = once(`index ${start} ${over}`, () => {
                const view = once(`indices ${over}`, () => this.view(over ? index.map((_, i) => index[i % 3 === 0 ? i : i % 3 === 1 ? i + 1 : i - 1]) : index, 34963));
                return this.accessors.push({ bufferView: view, byteOffset: start * 4, componentType: UINT, count, type: "SCALAR" }) - 1;
            });
            return [{ attributes, indices, material }];
        });
        if (primitives.length === 0) return null;
        const key = JSON.stringify(primitives);
        if (!this.made.has(key)) this.made.set(key, this.meshes.push({ primitives }) - 1);
        return this.made.get(key)!;
    }

    node(name: string, mesh: number, matrix: Matrix4 | null): void {
        this.nodes.push({ name, mesh, ...(matrix && { matrix: [...matrix] }) });
    }

    /** Its number, and where its pictures lie if it has any. */
    private material(given: Material3D, name: string, left: Set<string>, hasUvs: boolean, tint?: readonly number[]): { material: number; place: MaterialPlacement3D | null; colorPlace?: MaterialPlacement3D } {
        const { json, place, colorPlace } = isLitMaterial3D(given) ? this.lit(given, left, hasUvs) : { json: plain(given, left), place: null, colorPlace: undefined };
        const pbr = json.pbrMetallicRoughness as { baseColorFactor: number[] };
        if (tint) pbr.baseColorFactor = pbr.baseColorFactor.map((v, i) => (i < 3 ? v * tint[i] : v));
        if (pbr.baseColorFactor.some((v) => v > 1)) left.add(BRIGHT);
        pbr.baseColorFactor = pbr.baseColorFactor.map(share);
        const of: Json = { ...(name && { name }), ...json };
        const key = JSON.stringify(of);
        const known = this.known.get(key);
        if (known !== undefined) return { material: known, place, colorPlace };
        for (const used of Object.keys((of.extensions ?? {}) as Json)) this.extensions.add(used);
        const id = this.materials.push(of) - 1;
        this.known.set(key, id);
        return { material: id, place, colorPlace };
    }

    /** Every group of a lit material that glTF has a word for. */
    private lit(given: LitMaterial3D, left: Set<string>, hasUvs: boolean): { json: Json; place: MaterialPlacement3D | null; colorPlace?: MaterialPlacement3D } {
        const m = resolveLitMaterial3D(given);
        const { coat, sheen, glass, brushed, film } = m;
        const lit = m.lighting.type !== "unlit";
        const extensions: Json = {};
        const [r, g, b, a] = linear(m.color);
        const opacity = a * (m.opacity ?? 1);
        // A thin pane takes the whole tint, for which glTF has no volume.
        const pane = lit && glass.amount > 0 && glass.thickness === 0 && glass.tint !== undefined ? linear(glass.tint) : [1, 1, 1];
        const maps = this.maps(m, left, hasUvs);
        const pbr: Json = { baseColorFactor: [r * pane[0], g * pane[1], b * pane[2], opacity], metallicFactor: lit ? share(m.metalness) : 0, roughnessFactor: lit ? share(m.roughness) : 1 };
        if (maps.color) pbr.baseColorTexture = maps.color;
        if (lit && maps.metalRough) pbr.metallicRoughnessTexture = maps.metalRough;
        const out: Json = { pbrMetallicRoughness: pbr, ...surfaceOf(given, opacity < 1 || (m.maps.opacity !== undefined && !given.alphaTest), left) };
        if (!lit) extensions.KHR_materials_unlit = {};
        else {
            if (maps.normal) out.normalTexture = { ...maps.normal, scale: m.relief.normal };
            if (maps.occlusion) out.occlusionTexture = { ...maps.occlusion, strength: share(m.relief.occlusion) };
            if (m.emission !== undefined) {
                if (maps.emission) out.emissiveTexture = maps.emission;
                const light = linear(m.emission).slice(0, 3).map((v) => Math.max(v, 0));
                // A colour goes up to 1, and what is brighter is its strength.
                const over = Math.max(1, ...light), strength = Math.max(m.emissionStrength, 0) * over;
                out.emissiveFactor = light.map((v) => v / over);
                if (strength !== 1) extensions.KHR_materials_emissive_strength = { emissiveStrength: strength };
            }
            if (m.ior !== 1.5) extensions.KHR_materials_ior = { ior: Math.max(m.ior, 1) };
            if (coat.amount > 0) extensions.KHR_materials_clearcoat = { clearcoatFactor: share(coat.amount), clearcoatRoughnessFactor: share(coat.roughness) };
            if (sheen.amount > 0) extensions.KHR_materials_sheen = { sheenColorFactor: linear(sheen.color).slice(0, 3).map((c) => share(c * sheen.amount)), sheenRoughnessFactor: share(sheen.roughness) };
            if (glass.amount > 0) {
                extensions.KHR_materials_transmission = { transmissionFactor: share(glass.amount) };
                if (glass.thickness > 0) extensions.KHR_materials_volume = { thicknessFactor: glass.thickness, ...(glass.tint !== undefined && { attenuationColor: linear(glass.tint).slice(0, 3).map(share), attenuationDistance: glass.tintDepth > 0 ? glass.tintDepth : glass.thickness }) };
            }
            if (brushed.amount !== 0) {
                // Counted from the way u runs, which in the file is that of the pictures.
                const turn = maps.place?.rotation ?? 0;
                extensions.KHR_materials_anisotropy = { anisotropyStrength: share(Math.abs(brushed.amount)), anisotropyRotation: ((brushed.angle - turn + (brushed.amount < 0 ? 90 : 0)) * Math.PI) / 180, ...(maps.brushed && { anisotropyTexture: maps.brushed }) };
            }
            if (film.amount > 0) extensions.KHR_materials_iridescence = { iridescenceFactor: share(film.amount), iridescenceIor: Math.max(film.ior, 1), iridescenceThicknessMinimum: Math.max(film.thickness[0], 0), iridescenceThicknessMaximum: Math.max(film.thickness[1], 0), ...(maps.film && { iridescenceThicknessTexture: maps.film }) };
            if (m.lighting.type === "toon") left.add("the bands of toon shading");
            if (m.mirror.amount > 0) left.add("mirrors");
            if (m.layers.length > 0) left.add("the layers of its materials");
            if (m.environment !== 1) left.add("how much of the surroundings its materials take");
        }
        if (Object.keys(extensions).length > 0) out.extensions = extensions;
        return { json: out, place: maps.place, colorPlace: maps.colorPlace };
    }

    /** The pictures of a material that glTF has a place for, and where they all lie. */
    private maps(m: ResolvedLitMaterial3D, left: Set<string>, hasUvs: boolean): Pictures {
        const lit = m.lighting.type !== "unlit";
        const all: Record<string, Texture3D | undefined> = lit ? { ...m.maps, brushed: m.brushed.amount !== 0 ? m.brushed.map : undefined, film: m.film.amount > 0 ? m.film.map : undefined } : { color: m.maps.color, tint: m.maps.tint, opacity: m.maps.opacity };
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
        // A `fill` that lies by itself: by its own UVs on each side, while over the whole mesh it has no place in a file.
        const own: MaterialPlacement3D | undefined = m.fillPlace?.span === "side" ? { ...m.fillPlace, projection: "uv", size: null, sharpness: 4, breakup: null } : undefined;
        const projected = m.placement.projection !== "uv";
        const of = new Map<string, Readable>();
        for (const [key, t] of pictures) {
            const read = readable(t);
            if (!read) left.add("pictures drawn as the scene is, such as gradients and surfaces");
            else if ("src" in read && !host.image(read.src)) left.add(`the picture "${read.src}", which isn't loaded`);
            else if (key === "color" && m.fillPlace?.span === "object") left.add("pictures laid over a whole object");
            else if (projected && !(key === "color" && own)) left.add("pictures projected onto a mesh, which glTF lays by UVs");
            else of.set(key, read);
        }
        if (of.size === 0) return none;
        // The colour alone takes the first set of UVs; beside others it needs one of its own.
        const alone = own !== undefined && of.has("color") && [...of.keys()].every((key) => key === "color" || key === "opacity");
        const apart = own !== undefined && of.has("color") && !alone ? own : undefined;
        const pixels = (key: string) => pixelsOf(of.get(key)!, host, key === "normal" || key === "brushed")!;
        const coloured = (key: string) => (of.get(key)!.colorSpace === "linear" ? encoded(pixels(key)) : pixels(key));
        /** A picture made of those called `keys`. */
        const texture = (keys: string[], role: string, make: () => PixelData): Json | undefined => {
            const there = keys.filter((key) => of.has(key));
            if (there.length === 0) return undefined;
            const first = of.get(there[0])!;
            const id = this.texture([role, ...keys.map((key) => (of.has(key) ? this.idOf(of.get(key)!) : "-"))].join(), first, own && keys[0] === "color" ? "clamp" : m.wrap, make);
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
        if (new Set(surface.map((key) => JSON.stringify(this.samplerOf(of.get(key)!, m.wrap)))).size > 1) left.add("how each picture of a surface repeats, where they differ");
        // The usual one picture for all three goes as it is.
        const shared = new Set(surface.map((key) => this.idOf(of.get(key)!))).size === 1 && surface.length === 3;
        const orm = surface.length === 0 ? undefined : shared ? one("roughness") : texture(["occlusion", "roughness", "metalness"], "orm", () =>
            pack([of.has("occlusion") ? [pixels("occlusion"), 0] : 255, of.has("roughness") ? [pixels("roughness"), 1] : 255, of.has("metalness") ? [pixels("metalness"), 2] : 255, 255]));
        return {
            place: alone ? own : m.placement,
            colorPlace: apart,
            color: colour && (apart ? { ...colour, texCoord: 1 } : colour),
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

    private samplerOf(sampled: Readable, wrap: "clamp" | "repeat"): Json {
        return {
            wrapS: WRAPS[sampled.wrapS ?? wrap], wrapT: WRAPS[sampled.wrapT ?? wrap],
            magFilter: sampled.magFilter === "nearest" ? 9728 : 9729, minFilter: sampled.minFilter === "nearest" ? 9728 : 9987,
        };
    }

    private texture(key: string, sampled: Readable, wrap: "clamp" | "repeat", make: () => PixelData): number {
        const sampler = this.samplerOf(sampled, wrap);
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
    if (seeThrough && m.alphaTest) left.add("where a surface that is see-through as well is cut off (`alphaTest`)");
    return {
        ...((seeThrough || m.transparent) ? { alphaMode: "BLEND" } : m.alphaTest ? { alphaMode: "MASK", alphaCutoff: Math.max(m.alphaTest, 0) } : {}),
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
