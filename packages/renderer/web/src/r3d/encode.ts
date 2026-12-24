// Encodes core's Scene3D into the word stream ms-render3d decodes
// (crates/render3d/src/scene.rs; format in docs-3d-renderer.md).
//
// The encoder stays thin: it writes the descriptors' own values (NaN for an
// unset number, so the renderer applies three's defaults), parses colours
// with core's parseColor (gamma-encoded sRGB; the renderer linearizes), and
// calls core's own helpers where core already owns the answer: camera
// placement, cylinder radii, rounded boxes, extrusions and parametric surfaces
// (all evaluate to buffers here).

import {
    isLitMaterial3D, materialKindIssue3D, partMaterial3D, resolveLitMaterial3D, type MaterialParts3D, type MaterialPlacement3D, type ResolvedLitMaterial3D, type ResolvedMaterialLayer3D,
    isNoiseTexture3D, resolveTexture3D, type NoiseTexture3D, type Texture3D, type ImageTexture3D, type DataTexture3D, type SurfaceTexture3D,
    cylinderRadii, evaluateEllipsoid, evaluateExtrude, evaluateParametric, evaluateRoundedBox, parseColor,
    sphereRadii,
    resolveCameraPlacement, resolveShadowOptions3D, segmentsOf,
    type BufferGeometry3D, type CameraData3D, type Color, type EnvironmentData3D, type Geometry3D,
    type GpuTextureRef3D, type LightData3D, type LitMaterial3D, type Material3D, type RenderIssue, type Scene3D, type SurfaceMaterial3D,
    STUDIO_PANEL_DEFAULTS, type StudioData3D, type Transform3D, type VolumeMaterial3D,
} from "@motionscript/core";
import type { ModelFile, ModelGeometry } from "./gltf";
import { modelGeometry, poseModel } from "./model";
import { type ProgramHost, type ProgramTable, type ShaderScope3D, ShaderWriter } from "./programs";
import type { SkySun } from "./sun";

export const MAGIC = 0x52334431;
export const VERSION = 9;

type Vec = { x: number; y: number; z: number };
type VecIn = Vec | readonly number[] | number | undefined;

function vec(v: VecIn): Vec {
    if (v === undefined) return { x: 0, y: 0, z: 0 };
    if (typeof v === "number") return { x: v, y: v, z: v };
    if (Array.isArray(v)) return { x: v[0] ?? 0, y: v[1] ?? 0, z: v[2] ?? 0 };
    const o = v as Vec;
    return { x: o.x ?? 0, y: o.y ?? 0, z: o.z ?? 0 };
}

const EULER: Record<string, number> = { XYZ: 0, YXZ: 1, ZXY: 2, ZYX: 3, YZX: 4, XZY: 5 };
const TONE: Record<string, number> = { none: 0, linear: 1, reinhard: 2, cineon: 3, aces: 4, agx: 5, neutral: 6 };
const GEOMETRY: Record<string, number> = {
    box: 0, sphere: 1, plane: 2, cylinder: 3, cone: 4, torus: 5, torusKnot: 6, circle: 7, ring: 8, buffer: 9,
    capsule: 10, polyhedron: 11, lathe: 12, tube: 13, edges: 14, wireframe: 15,
};
const POLYHEDRON: Record<string, number> = { tetrahedron: 0, octahedron: 1, icosahedron: 2, dodecahedron: 3 };
const MATERIAL: Record<string, number> = {
    basic: 0, standard: 1, physical: 2, normal: 5, points: 6, lineBasic: 7,
    lineDashed: 8, sprite: 9, shadow: 10, toon: 11, depth: 13, surface: 15, volume: 16,
};
const POST_TYPES: ReadonlySet<string> = new Set(["shader", "bloom", "ssao", "dof", "outline", "ssr"]);
const LIGHT: Record<string, number> = { ambient: 0, hemisphere: 1, directional: 2, point: 3, spot: 4, area: 5 };
const FACES: Record<string, number> = { front: 0, back: 1, both: 2 };
const BLEND: Record<string, number> = { normal: 0, additive: 1, subtractive: 2, multiply: 3, none: 4 };

/** What a scene recorded that this encoder or the renderer does not draw yet. */
export interface EncodeReport {
    unsupported: Set<string>;
    /** User shaders' own problems, with the node that drew them. */
    issues?: RenderIssue[];
}

/** A texture the host must provide to the renderer under `id`. */
export interface TextureRequest {
    id: number;
    srgb: boolean;
    texture: ImageTexture3D | DataTexture3D | SurfaceTexture3D;
}

/**
 * Texture identity across frames: an image by `src`, data and surfaces by descriptor object. The host uploads
 * every request in `pending` (pixels for images and data, the 2D raster for
 * surfaces) and clears it.
 */
export class TextureTable {
    private byKey = new Map<unknown, Map<boolean, number>>();
    private next = 1;
    readonly pending: TextureRequest[] = [];
    readonly all = new Map<number, TextureRequest>();

    id(texture: Exclude<Texture3D, NoiseTexture3D>, srgb: boolean): number {
        const resolved = resolveTexture3D(texture) as ImageTexture3D | DataTexture3D | SurfaceTexture3D;
        const key = "src" in resolved ? resolved.src : resolved;
        let slot = this.byKey.get(key);
        if (!slot) this.byKey.set(key, (slot = new Map()));
        let id = slot.get(srgb);
        if (id === undefined) {
            id = this.next++;
            slot.set(srgb, id);
            const req = { id, srgb, texture: resolved };
            this.pending.push(req);
            this.all.set(id, req);
        }
        return id;
    }
}

class Writer {
    private buf = new ArrayBuffer(1 << 16);
    private u32 = new Uint32Array(this.buf);
    private f32 = new Float32Array(this.buf);
    n = 0;

    private room(k: number): void {
        if (this.n + k <= this.u32.length) return;
        let size = this.buf.byteLength * 2;
        while (size / 4 < this.n + k) size *= 2;
        const next = new ArrayBuffer(size);
        new Uint32Array(next).set(this.u32.subarray(0, this.n));
        this.buf = next;
        this.u32 = new Uint32Array(next);
        this.f32 = new Float32Array(next);
    }
    u(v: number): void { this.room(1); this.u32[this.n++] = v >>> 0; }
    f(v: number | undefined): void { this.room(1); this.f32[this.n++] = v === undefined ? NaN : v; }
    v3(v: Vec): void { this.f(v.x); this.f(v.y); this.f(v.z); }
    floats(a: ArrayLike<number>): void {
        this.room(a.length);
        for (let i = 0; i < a.length; i++) this.f32[this.n++] = a[i];
    }
    words(a: ArrayLike<number>): void {
        this.room(a.length);
        for (let i = 0; i < a.length; i++) this.u32[this.n++] = a[i] >>> 0;
    }
    color(c: Color | undefined): void {
        if (c === undefined) { this.u(0); this.f(0); this.f(0); this.f(0); this.f(0); return; }
        const [r, g, b, a] = typeof c === "string" ? parseColor(c) : (c as readonly number[]);
        this.u(1); this.f(r); this.f(g); this.f(b); this.f(a ?? 1);
    }
    segments(s: number | readonly number[] | undefined): void {
        if (s === undefined) { this.u(0); this.f(NaN); this.f(NaN); this.f(NaN); return; }
        if (typeof s === "number") { this.u(1); this.f(s); this.f(NaN); this.f(NaN); return; }
        this.u(2); this.f(s[0]); this.f(s[1]); this.f(s[2]);
    }
    result(): Uint32Array { return this.u32.slice(0, this.n); }
    /** Words `from..n` as a map key. */
    key(from: number): string { return Array.prototype.join.call(this.u32.subarray(from, this.n), ","); }
    copy(from: number): Uint32Array { return this.u32.slice(from, this.n); }
    same(from: number, words: Uint32Array): boolean {
        if (this.n - from !== words.length) return false;
        const u = this.u32;
        for (let i = 0; i < words.length; i++) if (u[from + i] !== words[i]) return false;
        return true;
    }
    set(i: number, v: number): void { this.u32[i] = v >>> 0; }
    append(other: Writer): void {
        this.room(other.n);
        this.u32.set(other.u32.subarray(0, other.n), this.n);
        this.n += other.n;
    }
}

function writeTransform(w: Writer, t: Transform3D | undefined): void {
    if (!t) { w.u(0); return; }
    let flags = 0;
    if (t.position !== undefined) flags |= 1;
    if (t.rotation !== undefined) flags |= 2;
    if (t.quaternion !== undefined) flags |= 4;
    if (t.scale !== undefined) flags |= 8;
    if (t.lookAt !== undefined) flags |= 16;
    if (t.visible === false) flags |= 32;
    if (t.shadow !== undefined) flags |= 64;
    if (t.renderOrder !== undefined) flags |= 128;
    w.u(flags);
    if (flags & 1) w.v3(vec(t.position as VecIn));
    if (flags & 2) {
        w.v3(vec(t.rotation as VecIn));
        w.u(EULER[(t.rotation as { order?: string }).order ?? "XYZ"] ?? 0);
    }
    if (flags & 4) { const q = t.quaternion!; w.f(q.x); w.f(q.y); w.f(q.z); w.f(q.w); }
    if (flags & 8) w.v3(vec(t.scale as VecIn));
    if (flags & 16) w.v3(vec(t.lookAt as VecIn));
    if (flags & 64) {
        const s = t.shadow;
        w.u(s === false ? 0 : s === true ? 1 : s === "cast" ? 2 : s === "receive" ? 3 : 4);
    }
    if (flags & 128) w.f(t.renderOrder);
}

function writeBuffer(w: Writer, b: BufferGeometry3D): void {
    const n = Math.floor(b.position.length / 3);
    const { skin, morphs } = b as ModelGeometry;
    const flags = (b.normal ? 1 : 0) | (b.uv ? 2 : 0) | (b.color ? 4 : 0) | (b.index ? 8 : 0)
        | (b.computeNormals ? 16 : 0) | (skin ? 32 : 0) | (morphs?.length ? 64 : 0);
    w.u(GEOMETRY.buffer);
    w.u(flags);
    w.u(n);
    w.u(b.index?.length ?? 0);
    w.floats(b.position);
    if (b.normal) w.floats(b.normal);
    if (b.uv) w.floats(b.uv);
    if (b.color) w.floats(b.color);
    if (b.index) w.words(b.index);
    if (skin) {
        for (let i = 0; i < n * 4; i += 2) w.u(skin.joints[i] | (skin.joints[i + 1] << 16));
        w.floats(skin.weights);
    }
    if (morphs?.length) {
        w.u(morphs.length);
        for (const m of morphs) {
            w.u((m.position ? 1 : 0) | (m.normal ? 2 : 0));
            if (m.position) w.floats(m.position);
            if (m.normal) w.floats(m.normal);
        }
    }
}

function writeGeometry(w: Writer, g: Geometry3D, report: EncodeReport): void {
    switch (g.type) {
        case "box": {
            if ((g.cornerRadius ?? 0) > 0) {
                const [sx, sy, sz] = segmentsOf(g.segments, [1, 1, 1]);
                writeBuffer(w, evaluateRoundedBox({
                    width: g.width ?? 1, height: g.height ?? 1, depth: g.depth ?? 1,
                    radius: g.cornerRadius!, segments: [sx, sy, sz],
                }));
                return;
            }
            w.u(GEOMETRY.box); w.f(g.width); w.f(g.height); w.f(g.depth); w.segments(g.segments);
            return;
        }
        case "sphere": {
            const [rx, ry, rz] = sphereRadii(g.radius);
            if (rx !== ry || ry !== rz) {
                const [ws, hs] = segmentsOf(g.segments, [32, 16]);
                writeBuffer(w, evaluateEllipsoid({
                    radius: [rx, ry, rz], segments: [ws, hs],
                    startAngle: g.startAngle ?? 0, sweep: g.sweep ?? 360,
                    startLatitude: g.startLatitude ?? 0, latitudeSweep: g.latitudeSweep ?? 180,
                }));
                return;
            }
            w.u(GEOMETRY.sphere); w.f(rx); w.segments(g.segments);
            w.f(g.startAngle); w.f(g.sweep); w.f(g.startLatitude); w.f(g.latitudeSweep);
            return;
        }
        case "plane":
            w.u(GEOMETRY.plane); w.f(g.width); w.f(g.height); w.segments(g.segments);
            return;
        case "cylinder": {
            const [top, bottom] = cylinderRadii(g.radius);
            w.u(GEOMETRY.cylinder); w.f(top); w.f(bottom); w.f(g.height); w.segments(g.segments);
            w.u(g.capped === false ? 0 : 1); w.f(g.startAngle); w.f(g.sweep);
            return;
        }
        case "cone":
            w.u(GEOMETRY.cone); w.f(g.radius); w.f(g.height); w.segments(g.segments);
            w.u(g.capped === false ? 0 : 1); w.f(g.startAngle); w.f(g.sweep);
            return;
        case "torus":
            w.u(GEOMETRY.torus); w.f(g.radius); w.f(g.thickness); w.segments(g.segments);
            w.f(g.startAngle); w.f(g.sweep);
            return;
        case "torusKnot":
            w.u(GEOMETRY.torusKnot); w.f(g.radius); w.f(g.thickness); w.segments(g.segments);
            w.f(g.windings?.[0]); w.f(g.windings?.[1]);
            return;
        case "circle":
            w.u(GEOMETRY.circle); w.f(g.radius); w.segments(g.segments); w.f(g.startAngle); w.f(g.sweep);
            return;
        case "ring":
            w.u(GEOMETRY.ring); w.f(g.radius); w.f(g.innerRadius); w.segments(g.segments);
            w.f(g.startAngle); w.f(g.sweep);
            return;
        case "buffer":
            writeBuffer(w, g);
            return;
        case "parametric":
            writeBuffer(w, evaluateParametric(g));
            return;
        case "extrude":
            writeBuffer(w, evaluateExtrude(g));
            return;
        case "capsule":
            w.u(GEOMETRY.capsule); w.f(g.radius); w.f(g.height); w.segments(g.segments);
            return;
        case "polyhedron": {
            // A polyhedron's segments are a detail count where 0 (unset) is
            // the plain solid.
            w.u(GEOMETRY.polyhedron); w.u(POLYHEDRON[g.shape ?? "icosahedron"] ?? 2); w.f(g.radius);
            w.f(g.segments === undefined ? 0 : segmentsOf(g.segments, [1])[0]);
            return;
        }
        case "lathe":
            w.u(GEOMETRY.lathe); w.u(g.points.length);
            for (const p of g.points) { const v = vec(p as VecIn); w.f(v.x); w.f(v.y); }
            w.segments(g.segments); w.f(g.startAngle); w.f(g.sweep);
            return;
        case "tube":
            w.u(GEOMETRY.tube); w.u(g.points.length);
            for (const p of g.points) w.v3(vec(p as VecIn));
            w.u(g.closed ? 1 : 0); w.f(g.radius); w.segments(g.segments);
            return;
        case "edges":
            w.u(GEOMETRY.edges); w.f(g.thresholdAngle);
            writeGeometry(w, g.source, report);
            return;
        case "wireframe":
            w.u(GEOMETRY.wireframe);
            writeGeometry(w, g.source, report);
            return;
        default:
            report.unsupported.add(`geometry:${g.type}`);
            w.u(255);
    }
}

/** Fixed: keyed by its own words. Rounded: a box or an extrusion evaluated to a
 *  buffer, keyed by its parameters. Slot: buffer data, keyed by where it is drawn. */
function classify(g: Geometry3D): "fixed" | "rounded" | "slot" {
    switch (g.type) {
        case "buffer": case "parametric": return "slot";
        case "box": return (g.cornerRadius ?? 0) > 0 ? "rounded" : "fixed";
        case "extrude": return "rounded";
        case "edges": case "wireframe": return classify(g.source) === "fixed" ? "fixed" : "slot";
        default: return "fixed";
    }
}

/** What a geometry evaluated to a buffer is made from, so an unchanged one is neither evaluated nor written again. */
function paramsKey(g: Geometry3D): string {
    if (g.type === "extrude") {
        const path = g.path as { toCommands?: () => unknown };
        const data = typeof path.toCommands === "function" ? path.toCommands() : g.path;
        return `extrude|${JSON.stringify([data, g.depth, g.segments, g.bevel])}`;
    }
    const b = g as Extract<Geometry3D, { type: "box" }>;
    return `rounded|${b.width}|${b.height}|${b.depth}|${b.cornerRadius}|${JSON.stringify(b.segments)}`;
}

/** A geometry's structure without its data, as the reconciler's `geometrySignature`. */
function signature(g: Geometry3D): string {
    const bag = g as unknown as Record<string, unknown>;
    let out: string = g.type;
    for (const k of Object.keys(bag).sort()) {
        const v = bag[k];
        if (k === "type" || k === "revision" || k === "staticData" || v === undefined || typeof v === "function") continue;
        if (k === "source") out += `|source=${signature(v as Geometry3D)}`;
        else if (ArrayBuffer.isView(v) || (Array.isArray(v) && v.length > 3)) out += `|${k}#${(v as ArrayLike<number>).length}`;
        else out += `|${k}=${typeof v === "object" ? JSON.stringify(v) : String(v)}`;
    }
    return out;
}

interface Slot {
    id: number;
    revision: number | undefined;
    /** A buffer's arrays, compared by identity when a revision or `staticData` vouches for them. */
    arrays: readonly unknown[];
    words: Uint32Array;
}

function arraysOf(g: Geometry3D): readonly unknown[] {
    if (g.type !== "buffer") return [];
    return [g.position, g.normal, g.uv, g.color, g.index, g.computeNormals];
}

/**
 * Geometry the renderer keeps across frames (stream v3). A geometry is sent
 * once as a def (id and geometry) and drawn by reference (geometry type 16).
 * An id's content never changes: new content takes a new id, and an id no
 * draw refers to in a frame is dropped, here and by the renderer, at that
 * frame. One table per renderer scene, beside its {@link TextureTable}.
 *
 * Fixed-shape geometry is keyed by its words. A buffer or parametric surface
 * is keyed by its slot, as the reconciler keys a drawable
 * (`<node>|<kind>|<signature>|<nth>`): an unchanged `revision` (and, for a
 * buffer, the same arrays) reuses the def without evaluating or copying it;
 * otherwise its fresh words are compared with the slot's last ones.
 */
export class GeometryTable {
    private next = 1;
    private byKey = new Map<string, number>();
    private slots = new Map<string, Slot>();
    private models = new Map<ModelGeometry, number>();
    private live = new Set<number>();
    private nth = new Map<string, number>();
    private defs = new Writer();
    private count = 0;

    /** Starts a frame. */
    begin(): void {
        this.live.clear();
        this.nth.clear();
        this.defs.n = 0;
        this.count = 0;
    }

    /** Ends a frame: writes its new defs and forgets what it didn't draw. */
    end(w: Writer): void {
        w.u(this.count);
        w.append(this.defs);
        for (const [k, id] of this.byKey) if (!this.live.has(id)) this.byKey.delete(k);
        for (const [k, s] of this.slots) if (!this.live.has(s.id)) this.slots.delete(k);
        for (const [k, id] of this.models) if (!this.live.has(id)) this.models.delete(k);
    }

    /** The def id for `g`, drawn by an op of `kind` in node scope `scope`. */
    ref(g: Geometry3D, scope: string, kind: string, report: EncodeReport): number {
        const d = this.defs;
        const shape = classify(g);
        if (shape !== "slot") {
            let key: string | undefined;
            if (shape === "rounded") {
                key = paramsKey(g);
                const known = this.byKey.get(key);
                if (known !== undefined) return this.use(known);
            }
            const start = d.n;
            d.u(0);
            writeGeometry(d, g, report);
            key ??= d.key(start + 1);
            const known = this.byKey.get(key);
            if (known !== undefined) {
                d.n = start;
                return this.use(known);
            }
            const id = this.add(start);
            this.byKey.set(key, id);
            return id;
        }
        const base = `${scope}|${kind}|${signature(g)}`;
        const n = this.nth.get(base) ?? 0;
        this.nth.set(base, n + 1);
        const key = `${base}|${n}`;
        const slot = this.slots.get(key);
        const revision = (g as { revision?: number }).revision;
        const arrays = arraysOf(g);
        if (slot && slot.revision === revision) {
            if (g.type === "parametric" && revision !== undefined) return this.use(slot.id);
            if (g.type === "buffer" && (revision !== undefined || g.staticData === true)
                && arrays.every((a, i) => a === slot.arrays[i])) return this.use(slot.id);
        }
        const start = d.n;
        d.u(0);
        writeGeometry(d, g, report);
        if (slot && d.same(start + 1, slot.words)) {
            d.n = start;
            slot.revision = revision;
            slot.arrays = arrays;
            return this.use(slot.id);
        }
        const id = this.add(start);
        this.slots.set(key, { id, revision, arrays, words: d.copy(start + 1) });
        return id;
    }

    /** The def id for a model file's own geometry, which never changes. */
    model(g: ModelGeometry): number {
        const known = this.models.get(g);
        if (known !== undefined) return this.use(known);
        const start = this.defs.n;
        this.defs.u(0);
        writeBuffer(this.defs, g);
        const id = this.add(start);
        this.models.set(g, id);
        return id;
    }

    private use(id: number): number {
        this.live.add(id);
        return id;
    }

    /** The def written at `start` (its id word first) becomes a new id. */
    private add(start: number): number {
        const id = this.next++;
        this.defs.set(start, id);
        this.count++;
        return this.use(id);
    }
}

const WRAP: Record<string, number> = { clamp: 0, repeat: 1, mirror: 2 };

/** A generated texture's sampler, as the renderer keys it (`sampler_key`). */
function gpuSampler(t: GpuTextureRef3D): number {
    return (WRAP[t.wrapS ?? "clamp"] ?? 0) | ((WRAP[t.wrapT ?? "clamp"] ?? 0) << 2)
        | (t.magFilter === "nearest" ? 16 : 0) | (t.minFilter === "nearest" ? 32 : 0) | (anisotropyLevel(t.anisotropy) << 6);
}

/** The maps beside `map`, in the order the renderer reads them. */
const OTHER_MAPS = ["normalMap", "roughnessMap", "metalnessMap", "emissionMap", "aoMap", "alphaMap"] as const;
/** Maps that hold colour rather than data. */
const COLOR_MAPS = new Set(["emissionMap"]);

function pair(v: unknown, d: number): [number, number] {
    if (v === undefined) return [d, d];
    if (Array.isArray(v)) return [v[0] ?? d, v[1] ?? d];
    const o = v as { x?: number; y?: number };
    return [o.x ?? d, o.y ?? d];
}

/** The map slot: id, three's `Texture.matrix` (setUvTransform), sampler flags. `place` stands in for the texture's own. */
function writeMap(w: Writer, map: Texture3D | undefined, textures: TextureTable | undefined, report: EncodeReport, srgbDefault = true, wrap = "clamp", place?: MaterialPlacement3D): void {
    // Noise has no pixels: the layers block describes it.
    if (map === undefined || !textures || isNoiseTexture3D(map)) {
        if (map !== undefined && !isNoiseTexture3D(map)) report.unsupported.add("texture:map");
        w.u(0); w.u(0); w.f(1); w.f(0); w.f(0); w.f(0); w.f(1); w.f(0); w.u(0);
        return;
    }
    const t = resolveTexture3D(map) as ImageTexture3D | DataTexture3D | SurfaceTexture3D;
    const srgb = t.colorSpace === undefined ? srgbDefault : t.colorSpace !== "linear";
    w.u(1);
    w.u(textures.id(map, srgb));
    const from = place ?? t;
    const [tx, ty] = pair(from.offset, 0);
    const [sx, sy] = place?.size ? [1 / place.size[0], 1 / place.size[1]] : pair(from.repeat, 1);
    const [cx, cy] = pair(from.center, 0);
    const r = ((from.rotation ?? 0) * Math.PI) / 180;
    const c = Math.cos(r), s = Math.sin(r);
    w.f(sx * c); w.f(sx * s); w.f(-sx * (c * cx + s * cy) + cx + tx);
    w.f(-sy * s); w.f(sy * c); w.f(-sy * (-s * cx + c * cy) + cy + ty);
    // Images and surfaces are DataTextures with flipY (true unless stated);
    // plain data textures keep three's DataTexture default, false.
    const flip = t.flipY ?? !("data" in t);
    w.u((WRAP[t.wrapS ?? wrap] ?? 0) | ((WRAP[t.wrapT ?? wrap] ?? 0) << 2) | (flip ? 16 : 0)
        | (t.magFilter === "nearest" ? 32 : 0) | (t.minFilter === "nearest" ? 64 : 0) | (anisotropyLevel(t.anisotropy) << 7));
}

/** `anisotropy` as the sampler's two bits: 1x, or rounded up to 4x, 8x or 16x (the most WebGPU allows). */
function anisotropyLevel(anisotropy: number | undefined): number {
    const a = anisotropy ?? 1;
    return a <= 1 ? 0 : a <= 4 ? 1 : a <= 8 ? 2 : 3;
}

/** Where a drawable's shader sits: its node and clock, and what writes it. */
interface MaterialContext {
    shaders: ShaderWriter;
    at: ShaderScope3D;
}

function writeMaterial(w: Writer, m: Material3D | VolumeMaterial3D, report: EncodeReport, textures: TextureTable | undefined, ctx: MaterialContext): void {
    const issue = (at: string, message: string) => report.issues?.push({ kind: "missing", feature: `material:${at}`, message, ...(ctx.at.node && { nodeId: ctx.at.node }) });
    const unknown = materialKindIssue3D(m.type);
    if (unknown) issue("type", unknown);
    const lit = unknown || isLitMaterial3D(m as Material3D) ? resolveLitMaterial3D(m as LitMaterial3D) : undefined;
    for (const { at, message } of lit?.issues ?? []) issue(at, message);
    const bag = lit ? onStream9(m as LitMaterial3D, lit) : m as unknown as Record<string, unknown>;
    const type = bag.type as string;
    const place = lit?.placement;
    const wrap = lit?.wrap;
    w.u(MATERIAL[type] ?? 1);
    const drawn = new Set<string>(LAYERED.has(type) ? OTHER_MAPS : type === "basic" ? ["alphaMap"] : []);
    w.color(bag.color as Color | undefined);
    w.f(bag.opacity as number | undefined);
    w.f(bag.roughness as number | undefined);
    w.f(bag.metalness as number | undefined);
    w.color(bag.emission as Color | undefined);
    w.f(bag.emissionStrength as number | undefined);
    w.f(bag.envMapIntensity as number | undefined);
    let flags = 0;
    if (bag.transparent === true) flags |= 1;
    if (bag.wireframe === true) flags |= 4;
    if (bag.vertexColors === true) flags |= 8;
    if (bag.flat === true) flags |= 16;
    if (bag.toneMapped === false) flags |= 32;
    if (bag.visible === false) flags |= 64;
    if (bag.depthTest === false) flags |= 128;
    if (bag.depthWrite !== undefined) flags |= 256 | (bag.depthWrite ? 512 : 0);
    if (bag.sizeAttenuation === false) flags |= 1024;
    if (bag.polygonOffset === true) flags |= 2048;
    const stack = LAYERED.has(type) ? lit!.layers : [];
    if (stack.length > 0) flags |= 4096;
    w.u(flags);
    w.u(FACES[(bag.faces as string) ?? "front"] ?? 0);
    w.u(BLEND[(bag.blend as string) ?? "normal"] ?? 0);
    w.f(bag.alphaTest as number | undefined);
    w.f(bag.size as number | undefined);
    w.color(bag.specular as Color | undefined);
    w.f(bag.shininess as number | undefined);
    writeMap(w, bag.map as Texture3D | undefined, textures, report, true, wrap, place);
    // v2: physical layers, dashes, the toon gradient.
    w.f(bag.clearcoat as number | undefined);
    w.f(bag.clearcoatRoughness as number | undefined);
    w.f(bag.transmission as number | undefined);
    w.f(bag.thickness as number | undefined);
    w.f(bag.ior as number | undefined);
    w.f(bag.attenuationDistance as number | undefined);
    w.color(bag.attenuationColor as Color | undefined);
    w.f(bag.dashSize as number | undefined);
    w.f(bag.gapSize as number | undefined);
    w.f(bag.scale as number | undefined);
    writeMap(w, bag.gradientMap as Texture3D | undefined, textures, report);
    // v4
    w.f(bag.polygonOffsetFactor as number | undefined);
    w.f(bag.polygonOffsetUnits as number | undefined);
    // v5: the other maps, and a user shader.
    const others = OTHER_MAPS.map((k) => (drawn.has(k) ? bag[k] as Texture3D | undefined : undefined));
    w.u(others.some((t) => t !== undefined) ? 1 : 0);
    if (others.some((t) => t !== undefined)) {
        others.forEach((t, i) => writeMap(w, t, textures, report, COLOR_MAPS.has(OTHER_MAPS[i]), wrap, place));
        const [nx, ny] = pair(bag.normalScale, 1);
        w.f(nx); w.f(ny); w.f(bag.aoMapIntensity as number | undefined);
    }
    // v7: a lit surface's mirror (a surface shader's is its own flag below).
    w.f(typeof bag.mirror === "number" ? bag.mirror : undefined);
    w.f(bag.mirrorFade as number | undefined);
    if (m.type === "surface" || m.type === "volume") {
        const s = m as SurfaceMaterial3D | VolumeMaterial3D;
        ctx.shaders.shader(s.type, s, ctx.at);
        w.u(s.type === "surface" && s.mirror ? 1 : 0);
        w.f(s.type === "surface" ? s.reach : undefined);
        w.u(s.type === "volume" ? s.steps ?? 64 : 0);
    }
    writeLayers(w, bag, textures, report, wrap, place);
    // v8: the layer stack, only when the flag says so: a material without one writes what 1.11 did.
    if (stack.length > 0) writeStack(w, stack, textures, report);
}

const FACE_NAMES: Partial<Record<Geometry3D["type"], readonly string[]>> = {
    box: ["right", "left", "top", "bottom", "front", "back"],
    cylinder: ["side", "top", "bottom"],
    cone: ["side", "top", "bottom"],
};

/** A material for each of a built-in shape's faces, in the renderer's order, or one for the whole. */
function facesOf(geometry: Geometry3D, material: Material3D, parts: MaterialParts3D | undefined): readonly Material3D[] {
    const names = parts && FACE_NAMES[geometry.type];
    if (!names) return [material];
    return names.map((name) => (Object.hasOwn(parts, name) ? partMaterial3D(material, parts[name]) : material));
}

/** A lit material in the kinds and fields stream 9 has. */
function onStream9(m: LitMaterial3D, r: ResolvedLitMaterial3D): Record<string, unknown> {
    const { maps, coat, sheen, glass, brushed, film, relief } = r;
    const layered = coat.amount > 0 || glass.amount > 0 || sheen.amount > 0 || brushed.amount > 0 || film.amount > 0 || r.ior !== 1.5;
    // A normal picture's green is up; in one that isn't flipped, up runs against v.
    const down = typeof maps.normal === "object" && !isNoiseTexture3D(maps.normal) && maps.normal.flipY === false;
    return {
        ...m,
        type: r.shading === "unlit" ? "basic" : r.shading === "toon" ? "toon" : layered ? "physical" : "standard",
        color: r.color, roughness: r.roughness, metalness: r.metalness, opacity: r.opacity, emission: r.emission, emissionStrength: r.emissionStrength, envMapIntensity: r.environment,
        map: maps.color, normalMap: maps.normal, roughnessMap: maps.roughness, metalnessMap: maps.metalness, emissionMap: maps.emission, aoMap: maps.occlusion, alphaMap: maps.opacity,
        normalScale: [relief.normal, down ? -relief.normal : relief.normal], aoMapIntensity: relief.occlusion,
        displacementMap: maps.height, displacementScale: relief.height, displacementBias: -relief.level * relief.height,
        mirror: r.mirror.amount || undefined, mirrorFade: r.mirror.fade || undefined,
        clearcoat: coat.amount, clearcoatRoughness: coat.roughness,
        transmission: glass.amount, thickness: glass.thickness, ior: r.ior, attenuationColor: glass.tint, attenuationDistance: glass.tint === undefined ? undefined : glass.tintDepth,
        sheen: sheen.amount, sheenColor: sheen.color, sheenRoughness: sheen.roughness,
        anisotropy: brushed.amount || undefined, anisotropyRotation: brushed.angle, anisotropyMap: brushed.map,
        iridescence: film.amount || undefined, iridescenceIOR: film.ior, iridescenceThicknessRange: film.thickness, iridescenceThicknessMap: film.map,
        gradientMap: r.ramp,
    };
}

const LAYERED: ReadonlySet<string> = new Set(["standard", "physical"]);
const WHERE: Record<string, number> = { all: 0, rim: 1, facing: 2, bottom: 3 };
const PATTERN: Record<string, number> = { even: 0, noise: 1, picture: 2 };

/** Per layer, bottom first: where and pattern, strength, spread, scale, seed, the picture, the colour change, roughness, metal. */
function writeStack(w: Writer, layers: readonly ResolvedMaterialLayer3D[], textures: TextureTable | undefined, report: EncodeReport): void {
    w.u(layers.length);
    for (const l of layers) {
        w.u(WHERE[l.where] | (PATTERN[l.pattern] << 4));
        w.f(l.strength);
        w.f(l.spread);
        w.f(l.scale);
        w.f(l.seed);
        writeMap(w, l.picture, textures, report, false, "repeat");
        w.color(l.color?.color);
        w.f(l.color?.amount ?? 0);
        w.f(l.roughness);
        w.f(l.metal);
    }
}

/** Materials whose vertex stage reads `displacementMap`. */
const DISPLACED: ReadonlySet<string> = new Set(["basic", "standard", "physical", "toon"]);
/** The slots that may read noise or a triplanar projection, in the renderer's order. */
const SOURCES = ["map", "roughnessMap", "normalMap", "displacementMap"];
const NOISE_KIND: Record<string, number> = { fbm: 0, ridged: 1, turbulence: 2, cells: 3 };

/** v6: sheen, anisotropy, iridescence, displacement, and where each source reads from; one word when none is set. */
function writeLayers(w: Writer, bag: Record<string, unknown>, textures: TextureTable | undefined, report: EncodeReport, wrap?: string, place?: MaterialPlacement3D): void {
    const type = bag.type as string;
    const sources = SOURCES.map((k) => (k === "displacementMap" && !DISPLACED.has(type) ? undefined : bag[k] as Texture3D | undefined));
    const projected = (t: unknown) => t !== undefined && !isNoiseTexture3D(t) && place !== undefined && place.projection !== "uv";
    if (place?.projection === "world") report.unsupported.add("texture:world-projection");
    const physical = type === "physical" && ["sheen", "anisotropy", "iridescence"].some((k) => (bag[k] ?? 0) !== 0);
    if (!physical && sources[3] === undefined && !sources.some((t) => isNoiseTexture3D(t) || projected(t))) {
        w.u(0);
        return;
    }
    w.u(1);
    w.color(bag.sheenColor as Color | undefined);
    w.f(bag.sheen as number | undefined);
    w.f(bag.sheenRoughness as number | undefined);
    w.f(bag.anisotropy as number | undefined);
    w.f(bag.anisotropyRotation as number | undefined);
    writeMap(w, bag.anisotropyMap as Texture3D | undefined, textures, report, false, wrap, place);
    w.f(bag.iridescence as number | undefined);
    w.f(bag.iridescenceIOR as number | undefined);
    const range = bag.iridescenceThicknessRange as readonly [number, number] | undefined;
    w.f(range?.[0]);
    w.f(range?.[1]);
    writeMap(w, bag.iridescenceThicknessMap as Texture3D | undefined, textures, report, false, wrap, place);
    writeMap(w, sources[3], textures, report, false, wrap, place);
    w.f(bag.displacementScale as number | undefined);
    w.f(bag.displacementBias as number | undefined);
    for (const t of sources) {
        if (isNoiseTexture3D(t)) {
            w.u(2);
            w.f(t.scale ?? 4); w.f(t.octaves ?? 4); w.f(t.seed ?? 0); w.f(NOISE_KIND[t.noise] ?? 0);
            continue;
        }
        w.u(projected(t) ? 1 : 0);
        w.f(0); w.f(0); w.f(0); w.f(0);
    }
    w.f(place?.sharpness);
    const colors = isNoiseTexture3D(sources[0]) ? sources[0].colors : undefined;
    w.color(colors?.[0]);
    w.color(colors?.[1]);
}

function writeLight(w: Writer, l: LightData3D, t: Transform3D | undefined): void {
    const bag = l as unknown as Record<string, unknown>;
    w.u(LIGHT[l.type] ?? 0);
    w.color(bag.color as Color | undefined);
    w.f(l.intensity);
    w.color(bag.sky as Color | undefined);
    w.color(bag.ground as Color | undefined);
    w.f(bag.distance as number | undefined);
    w.f(bag.decay as number | undefined);
    w.f(bag.angle as number | undefined);
    w.f(bag.penumbra as number | undefined);
    const target = bag.target as VecIn;
    w.u(target === undefined ? 0 : 1);
    w.v3(vec(target));
    const declared = bag.shadow as Parameters<typeof resolveShadowOptions3D>[0];
    const options = declared === undefined ? null : resolveShadowOptions3D(declared);
    w.u(options ? 1 : 0);
    w.f(options?.softness);
    w.f(options?.extent);
    w.f(bag.width as number | undefined);
    w.f(bag.height as number | undefined);
    writeTransform(w, t);
}

function writeCamera(w: Writer, c: CameraData3D): void {
    w.u(c.type === "orthographic" ? 1 : 0);
    const placement = resolveCameraPlacement(c);
    writeTransform(w, { ...c, position: placement.position, lookAt: placement.lookAt });
    w.f(c.type === "perspective" ? c.fov : undefined);
    w.f(c.zoom);
    w.f(c.type === "orthographic" ? c.frustumHeight : undefined);
    w.f(c.near);
    w.f(c.far);
    w.f(c.distance);
}

/** What of a scene's surroundings the host knows. */
export interface SceneHost {
    /** The id an environment's picture is uploaded under, and the sun taken out of it. */
    panorama?(environment: EnvironmentData3D): { id: number; sun?: SkySun } | null;
    /** Drawn pixels in one of the viewport's. */
    pixelRatio?: number;
    /** A model file, once it is loaded. */
    model?(src: string): ModelFile | null;
}

interface Surroundings {
    of: EnvironmentData3D;
    weight: number;
    picture?: { id: number; sun?: SkySun };
}

/** An environment the renderer can draw, or nothing and why. */
function writable(of: EnvironmentData3D, weight: number, host: SceneHost | undefined, report: EncodeReport): Surroundings[] {
    // The renderer drops a picture no share is drawn of, and the host must not count it as uploaded.
    if (weight <= 0) return [];
    if (of.shader) return [{ of, weight }];
    const files = of.src ?? of.faces;
    if (files === undefined) return of.studio ? [{ of, weight }] : [];
    const picture = host?.panorama?.(of);
    if (!picture) {
        report.unsupported.add(`environment:${files}`);
        return [];
    }
    if (of.sun && !picture.sun) {
        report.issues?.push({ kind: "missing", feature: `environment:sun:${files}`, message: `The sky "${files}" has no clear sun to make a light of (it is overcast, a night or an interior): it lights the scene as it is, and casts no shadow. Add a sun light, or leave out \`sun\`.` });
    }
    return [{ of, weight, picture }];
}

function writeStudio(w: Writer, { floor, backdrop, panels }: StudioData3D): void {
    w.color(floor);
    w.color(backdrop);
    w.u(panels.length);
    for (const given of panels) {
        const p = { ...STUDIO_PANEL_DEFAULTS, ...given };
        w.v3(vec(p.position as VecIn));
        w.f(p.width);
        w.f(p.height);
        w.f(p.softness);
        w.color(p.color);
        w.f(p.intensity);
    }
}

/** How far a camera is from what it looks at. */
function focusOf(c: CameraData3D | null): number | undefined {
    if (!c) return undefined;
    const placement = resolveCameraPlacement(c);
    const p = vec(placement.position as VecIn), t = vec(placement.lookAt as VecIn);
    return Math.hypot(p.x - t.x, p.y - t.y, p.z - t.z);
}

/**
 * Encodes a recorded scene. `report` collects what will not draw. With
 * `geometries`, geometry goes by reference to defs the renderer keeps (pass
 * the same table every frame of one renderer scene); without, inline.
 */
export function encodeScene3D(
    scene: Scene3D,
    report: EncodeReport = { unsupported: new Set() },
    textures?: TextureTable,
    geometries?: GeometryTable,
    programs?: { host: ProgramHost; table: ProgramTable },
    host?: SceneHost,
): Uint32Array {
    const w = new Writer();
    geometries?.begin();
    programs?.table.begin();
    const shaders = new ShaderWriter(w, programs?.host, programs?.table, (t) => writeMap(w, t, textures, report), gpuSampler, report);
    const root: ShaderScope3D = { node: "", time: scene.elapsed ?? 0 };
    const at: ShaderScope3D[] = [root];
    const ctx = (): MaterialContext => ({ shaders, at: at[at.length - 1] });
    // The node scopes the ops sit in (core puts the node id on a push's `key`).
    const scopes: string[] = [""];
    const gpuArguments = (g: Geometry3D) => {
        if (g.type === "gpu") shaders.ref(g.indirect, ctx().at);
    };
    const loaded = (src: string): ModelFile | null => {
        const file = host?.model?.(src) ?? null;
        if (!file) report.unsupported.add(`model:${src}`);
        for (const what of file?.unread ?? []) report.unsupported.add(`model:${src}:${what}`);
        return file;
    };
    /** A geometry out of a model file as the buffers it is, wherever it sits. */
    const resolved = (g: Geometry3D): Geometry3D => {
        if (g.type === "edges" || g.type === "wireframe") {
            const source = resolved(g.source);
            return source === g.source ? g : { ...g, source };
        }
        if (g.type !== "modelGeometry") return g;
        const file = loaded(g.src);
        return (file && modelGeometry(file, g.node)) ?? { type: "buffer", position: [], staticData: true };
    };
    const geometry = (given: Geometry3D, kind: string) => {
        const g = resolved(given);
        if (g.type === "gpu") {
            w.u(17);
            shaders.ref(g.vertices, ctx().at);
            shaders.ref(g.indices, ctx().at);
            w.u(g.count ?? 0);
            return;
        }
        if (!geometries) return writeGeometry(w, g, report);
        w.u(16);
        w.u(geometries.ref(g, scopes[scopes.length - 1], kind, report));
    };
    w.u(MAGIC);
    w.u(VERSION);

    const tone = scene.toneSettings();
    w.u(TONE[tone?.mapping ?? "aces"] ?? 4);
    w.f(tone?.exposure);
    const shadows = scene.shadowSettings();
    w.u(shadows?.enabled === true ? 1 : 0);
    w.u(shadows?.quality === "low" ? 0 : shadows?.quality === "high" ? 2 : 1);
    const fog = scene.fogDescriptor();
    w.u(!fog ? 0 : fog.density !== undefined ? 2 : 1);
    w.color(fog?.color);
    w.f(fog?.near);
    w.f(fog?.far);
    w.f(fog?.density);
    const env = scene.environmentDescriptor();
    w.u(env?.background ? 1 : 0);
    w.f(env?.blur);
    const surroundings = (env?.blend ? [[env.blend.from, 1 - env.blend.amount], [env, env.blend.amount]] as const : env ? [[env, 1]] as const : [])
        .flatMap(([e, weight]) => writable(e, weight, host, report));
    w.u(surroundings.length);
    for (const { of, weight, picture } of surroundings) {
        w.u(of.shader ? 2 : picture ? 1 : 0);
        w.f(of.intensity);
        w.f(weight);
        w.v3(vec(of.rotation as VecIn));
        if (of.shader) shaders.shader("sky", of.shader, root);
        else if (picture) {
            w.u(picture.id);
            w.u(picture.sun ? 1 : 0);
            if (picture.sun) for (const v of [...picture.sun.direction, ...picture.sun.color]) w.f(v);
        } else writeStudio(w, of.studio!);
    }
    // v5: volumetric fog, post.
    w.u(fog?.shader ? 1 : 0);
    if (fog?.shader) {
        shaders.shader("air", fog.shader, root);
        w.u(fog.steps ?? 48);
        w.f(fog.reach ?? 200);
    }
    // A stored pass of a type this renderer has no code for would otherwise leave the count and the words disagreeing.
    const post = scene.postEffects().filter((p) => {
        if (POST_TYPES.has(p.type)) return true;
        report.unsupported.add(`post:${p.type}`);
        return false;
    });
    w.u(post.length);
    for (const p of post) {
        if (p.type === "shader") { w.u(0); shaders.shader("post", p, root); }
        else if (p.type === "bloom") { w.u(1); w.f(p.threshold); w.f(p.strength); w.f(p.radius); }
        else if (p.type === "ssao") { w.u(2); w.f(p.radius); w.f(p.intensity); }
        else if (p.type === "dof") { w.u(3); w.f(p.focus ?? focusOf(scene.cameraDescriptor())); w.f(p.aperture); w.f(p.maxBlur); }
        else if (p.type === "outline") { w.u(4); w.color(p.color); w.f((p.thickness ?? 2) * (host?.pixelRatio ?? 1)); }
        else if (p.type === "ssr") { w.u(5); w.f(p.strength); w.f(p.reach); w.f(p.thickness); }
    }

    const ops = scene.ops();
    w.u(ops.length);
    for (const op of ops) {
        switch (op.kind) {
            case "push": {
                const key = (op.transform as { key?: unknown } | undefined)?.key;
                scopes.push(key === undefined ? `${scopes[scopes.length - 1]}/${scopes.length}` : String(key));
                at.push({ node: key === undefined ? "" : String(key), time: (op.transform as { time?: number } | undefined)?.time ?? at[at.length - 1].time });
                w.u(1); writeTransform(w, op.transform);
                break;
            }
            case "pop":
                if (scopes.length > 1) { scopes.pop(); at.pop(); }
                w.u(2);
                break;
            case "light":
                w.u(3); writeLight(w, op.light, op.transform);
                break;
            case "camera": w.u(4); writeCamera(w, op.camera); break;
            case "mesh": {
                w.u(5);
                geometry(op.geometry, op.kind);
                const list = facesOf(op.geometry, op.material, op.parts);
                w.u(list.length);
                for (const m of list) writeMaterial(w, m, report, textures, ctx());
                gpuArguments(op.geometry);
                writeTransform(w, op.transform);
                break;
            }
            case "instances": {
                w.u(6);
                geometry(op.geometry, op.kind);
                writeMaterial(w, op.material, report, textures, ctx());
                gpuArguments(op.geometry);
                writeTransform(w, op.transform);
                w.u(op.instances.length);
                for (const t of op.instances) writeTransform(w, t);
                const colors = op.colors ?? [];
                w.u(colors.length);
                for (const c of colors) {
                    const [r, g, b, a] = typeof c === "string" ? parseColor(c) : (c as readonly number[]);
                    w.f(r); w.f(g); w.f(b); w.f(a ?? 1);
                }
                break;
            }
            case "points":
                w.u(7); geometry(op.geometry, op.kind); writeMaterial(w, op.material, report, textures, ctx());
                gpuArguments(op.geometry);
                writeTransform(w, op.transform);
                break;
            case "line":
                w.u(8); geometry(op.geometry, op.kind); writeMaterial(w, op.material, report, textures, ctx());
                w.u(op.mode === "segments" ? 1 : op.mode === "loop" ? 2 : 0);
                gpuArguments(op.geometry);
                writeTransform(w, op.transform);
                break;
            case "sprite":
                w.u(9); writeMaterial(w, op.material, report, textures, ctx()); writeTransform(w, op.transform);
                break;
            case "particles":
                w.u(11);
                geometry(op.geometry, op.kind);
                writeMaterial(w, op.material, report, textures, ctx());
                w.u(op.count);
                w.u(op.sort === "depth" ? 1 : 0);
                w.f(op.soft);
                shaders.ref(op.from, ctx().at);
                shaders.ref(op.indirect, ctx().at);
                writeTransform(w, op.transform);
                break;
            case "volume":
                w.u(12);
                w.f(op.width); w.f(op.height); w.f(op.depth);
                writeMaterial(w, op.material, report, textures, ctx());
                writeTransform(w, op.transform);
                break;
            case "model": {
                w.u(10); writeTransform(w, op.transform);
                const file = loaded(op.src);
                const parts = file ? poseModel(file, op.animation, op.parts) : [];
                w.u(parts.length);
                for (const p of parts) {
                    const { geometry: g, kind } = p.primitive;
                    w.u(kind === "points" ? 1 : kind === "segments" ? 2 : 0);
                    if (geometries) { w.u(16); w.u(geometries.model(g)); }
                    else writeBuffer(w, g);
                    writeMaterial(w, p.material, report, textures, ctx());
                    w.u(p.matrices.length / 16);
                    w.floats(p.matrices);
                    w.u((p.joints ? 1 : 0) | (p.weights ? 2 : 0) | (p.bounds ? 4 : 0));
                    if (p.joints) { w.u(p.joints.length / 12); w.floats(p.joints); }
                    if (p.weights) { w.u(p.weights.length); w.floats(p.weights); }
                    if (p.bounds) w.floats(p.bounds);
                }
                break;
            }
        }
    }
    if (geometries) geometries.end(w);
    else w.u(0);
    shaders.programs(programs ? scene.sims() : []);
    return w.result();
}
