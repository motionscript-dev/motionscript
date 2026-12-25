// Encodes core's Scene3D into the word stream ms-render3d decodes
// (crates/render3d/src/scene.rs; format in docs-3d-renderer.md).
//
// The encoder stays thin: it writes the descriptors' own values (NaN for an
// unset number, so the renderer applies its defaults), parses colours
// with core's parseColor (gamma-encoded sRGB; the renderer linearizes), and
// calls core's own helpers where core already owns the answer: camera
// placement, solids (a plain shape goes as its numbers, see solids.ts) and
// parametric surfaces (evaluated to buffers here).

import {
    partMaterial3D, evaluateParametric, parseColor, solidOf,
    cameraIssues3D, fitCamera3D, fitLight3D, fogLengths3D, LENS_DEFAULTS, LIGHT_DEFAULTS, lightColor3D, lightIssues3D, NO_PASS, resolveCameraPlacement, sunPlace3D, TWO_LENSES,
    type Lens3D, type LightType3D, type BufferGeometry3D, type CameraData3D, type Color, type EnvironmentData3D, type Geometry3D,
    type LightData3D, type Material3D, type MaterialParts3D, type RenderIssue, type Scene3D, type Scene3DOp, type Solid,
    identity4, invert4, MOST_SCATTERED, multiply4, resolveScatter3D, transformMatrix4,
    type Matrix4, type ScatterMask3D, type ScatterOp3D, type WearWidths3D, wearWidths3D,
    resolveTexture3D, studioData3D, studioPanel3D, type StudioData3D, type Transform3D,
} from "@motionscript/core";
import type { ModelFile, ModelGeometry } from "./gltf";
import { lowestAtRest } from "./ground";
import { materialIssue, uvsOf, writeMaterial, type MaterialContext } from "./materials";
import { modelGeometry, poseModel } from "./model";
import { type ProgramHost, type ProgramTable, type ShaderScope3D, ShaderWriter } from "./programs";
import { namesHave, partNames, writeParts, writePlain, writeText, type SolidMesh } from "./solids";
import { rowsPicture, type MaskPicture, type SurfaceMesh } from "./scatter";
import { levelsOf, modelMeshes, ScatterTable, through } from "./scattered";
import type { SkySun } from "./sun";
import { MOST_WORN, MOST_WORN_COPIES, unitOf, wearAt, type WornGeometry } from "./wear";
import { colorTexels, gpuSampler, isPicture3D, writePicture, type Picture3D, type TextureTable } from "./textures";

export const MAGIC = 0x52334431;
export const VERSION = 23;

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
const BUFFER = 9, EDGES = 14, WIREFRAME = 15, REF = 16, GPU = 17;
const POST_TYPES: ReadonlySet<string> = new Set(["shader", "bloom", "outline", "ssr"]);
const LIGHT: Record<LightType3D, number> = { ambient: 0, sky: 1, sun: 2, lamp: 3, spot: 4, softBox: 5 };

/** What a scene recorded that this encoder or the renderer does not draw yet. */
export interface EncodeReport {
    unsupported: Set<string>;
    /** User shaders' own problems, with the node that drew them. */
    issues?: RenderIssue[];
}

export class Writer {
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
    floats(a: ArrayLike<number>, n = a.length): void {
        this.room(n);
        for (let i = 0; i < n; i++) this.f32[this.n++] = a[i];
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

const SHADOW = new Map<unknown, number>([[false, 0], [true, 1], ["cast", 2], ["receive", 3]]);

function writeTransform(w: Writer, t: Transform3D | undefined, report?: EncodeReport): void {
    if (!t) { w.u(0); return; }
    let flags = 0;
    if (t.position !== undefined) flags |= 1;
    if (t.rotation !== undefined) flags |= 2;
    if (t.quaternion !== undefined) flags |= 4;
    if (t.scale !== undefined) flags |= 8;
    if (t.lookAt !== undefined) flags |= 16;
    if (t.visible === false) flags |= 32;
    const shadow = SHADOW.get(t.shadow);
    if (shadow !== undefined) flags |= 64;
    else if (t.shadow != null) wrongShadow(report, `A mesh's \`shadow\` is true, false, "cast" or "receive", not ${JSON.stringify(t.shadow)}: it casts and receives as if there were none.`);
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
    if (flags & 64) w.u(shadow!);
    if (flags & 128) w.f(t.renderOrder);
}

function wrongShadow(report: EncodeReport | undefined, message: string): void {
    const feature = "mesh:shadow";
    if (!report?.issues?.some((said) => said.feature === feature && said.message === message)) report?.issues?.push({ kind: "params", feature, message });
}

/** How many numbers of each array there are for a vertex. */
const EACH = { normal: 3, uv: 2, color: 3 } as const;

/** The arrays of `b` that don't reach its last vertex. */
function shortOf(b: BufferGeometry3D): (keyof typeof EACH)[] {
    const n = Math.floor(b.position.length / 3);
    return (Object.keys(EACH) as (keyof typeof EACH)[]).filter((k) => b[k] && b[k].length < n * EACH[k]);
}

function writeBuffer(w: Writer, b: BufferGeometry3D): void {
    const n = Math.floor(b.position.length / 3);
    const { skin, morphs, wear } = b as ModelGeometry & Partial<WornGeometry>;
    const flags = (b.normal ? 1 : 0) | (b.uv ? 2 : 0) | (b.color ? 4 : 0) | (b.index ? 8 : 0)
        | (b.computeNormals ? 16 : 0) | (skin ? 32 : 0) | (morphs?.length ? 64 : 0) | (b.parts?.length ? 128 : 0) | (wear ? 256 : 0);
    w.u(BUFFER);
    w.u(flags);
    w.u(n);
    w.u(b.index?.length ?? 0);
    w.floats(b.position, n * 3);
    if (b.normal) w.floats(b.normal, n * EACH.normal);
    if (b.uv) w.floats(b.uv, n * EACH.uv);
    if (b.color) w.floats(b.color, n * EACH.color);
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
    if (b.parts?.length) writeParts(w, b.parts);
    // v23: where it bends.
    if (wear) {
        w.f(wear.widths.edges);
        w.f(wear.widths.creases);
        w.floats(wear.values, n * 2);
        w.u(wear.own);
        w.u(wear.ends.length);
        w.words(wear.ends);
    }
}

const NOTHING: BufferGeometry3D = { type: "buffer", position: [], staticData: true };

function writeGeometry(w: Writer, g: Geometry3D, report: EncodeReport): void {
    switch (g.type) {
        case "solid": {
            const plain = solidOf(g).plain();
            if (plain) writePlain(w, plain);
            else writeBuffer(w, NOTHING);
            return;
        }
        case "buffer":
            writeBuffer(w, g);
            return;
        case "parametric":
            writeBuffer(w, evaluateParametric(g));
            return;
        case "edges":
            w.u(EDGES); w.f(g.thresholdAngle);
            writeGeometry(w, g.source, report);
            return;
        case "wireframe":
            w.u(WIREFRAME);
            writeGeometry(w, g.source, report);
            return;
        default:
            report.unsupported.add(`geometry:${g.type}`);
            w.u(255);
    }
}

/** Fixed: keyed by its own words. Slot: buffer data, keyed by where it is drawn. */
function classify(g: Geometry3D): "fixed" | "slot" {
    switch (g.type) {
        case "buffer": case "parametric": return "slot";
        case "edges": case "wireframe": return classify(g.source);
        default: return "fixed";
    }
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
    return [g.position, g.normal, g.uv, g.color, g.index, g.computeNormals, g.parts];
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
    /** What is drawn of buffers that never change: themselves, and the lines over them. */
    private kept = new Map<BufferGeometry3D, Map<string, number>>();
    private live = new Set<number>();
    /** The plain solids among them, for what the renderer says of one later. */
    readonly solids = new Map<number, Solid>();
    /** The node each def was first drawn by this frame. */
    private nodes = new Map<number, string>();
    private nth = new Map<string, number>();
    private defs = new Writer();
    private count = 0;
    /** What is scattered, which the renderer keeps as it does these. */
    readonly scatters = new ScatterTable();

    /** Starts a frame. */
    begin(): void {
        this.scatters.begin();
        this.live.clear();
        this.nodes.clear();
        this.nth.clear();
        this.defs.n = 0;
        this.count = 0;
    }

    /** Def `id` is drawn by `node`. */
    drawn(id: number, node: string): number {
        if (!this.nodes.has(id)) this.nodes.set(id, node);
        return id;
    }

    /** The node that draws def `id`, "" outside any. */
    nodeOf(id: number): string {
        return this.nodes.get(id) ?? "";
    }

    /** Ends a frame: writes its new defs and forgets what it didn't draw. */
    end(w: Writer): void {
        this.scatters.end();
        w.u(this.count);
        w.append(this.defs);
        for (const [k, id] of this.byKey) if (!this.live.has(id)) this.byKey.delete(k);
        for (const [k, s] of this.slots) if (!this.live.has(s.id)) this.slots.delete(k);
        for (const [k, ids] of this.kept) {
            for (const [as, id] of ids) if (!this.live.has(id)) ids.delete(as);
            if (ids.size === 0) this.kept.delete(k);
        }
        for (const id of this.solids.keys()) if (!this.live.has(id)) this.solids.delete(id);
    }

    /** The def id for `g`, drawn by an op of `kind` in node scope `scope`. */
    ref(g: Geometry3D, scope: string, kind: string, report: EncodeReport): number {
        const d = this.defs;
        if ("solid" in g) return this.model(g as SolidMesh);
        if ((g.type === "edges" || g.type === "wireframe") && "solid" in g.source) {
            return this.once(g.source as SolidMesh, g.type === "edges" ? `edges ${g.thresholdAngle}` : g.type, () => writeGeometry(d, g, report));
        }
        if (classify(g) !== "slot") {
            const start = d.n;
            d.u(0);
            writeGeometry(d, g, report);
            const key = d.key(start + 1);
            const known = this.byKey.get(key);
            if (known !== undefined) {
                d.n = start;
                return this.use(known);
            }
            const id = this.add(start);
            this.byKey.set(key, id);
            if (g.type === "solid") this.solids.set(id, solidOf(g));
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

    /** The def id for a mesh that never changes: a model file's, or a solid's. */
    model(g: BufferGeometry3D): number {
        return this.once(g, "", () => writeBuffer(this.defs, g));
    }

    private once(of: BufferGeometry3D, as: string, write: () => void): number {
        let ids = this.kept.get(of);
        if (!ids) this.kept.set(of, (ids = new Map()));
        const known = ids.get(as);
        if (known !== undefined) return this.use(known);
        const start = this.defs.n;
        this.defs.u(0);
        write();
        const id = this.add(start);
        ids.set(as, id);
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

/** Whether there is a light to write; one that is written wrong is said, and what of it makes sense is drawn. */
function lit(l: LightData3D, node: string, report: EncodeReport): boolean {
    for (const message of lightIssues3D(l)) report.issues?.push({ kind: "data", feature: `3d:light:${String((l as { type?: unknown } | null)?.type)}`, message, ...(node && { nodeId: node }) });
    return Object.hasOwn(LIGHT, (l as { type?: string } | null)?.type ?? "");
}

function writeLight(w: Writer, written: LightData3D): void {
    const l = fitLight3D(written);
    const all = { ...LIGHT_DEFAULTS[l.type], ...l } as Record<string, unknown>;
    const num = (key: string) => Number(all[key] ?? 0);
    const strength = Math.max(num("intensity"), 0);
    const colour = (key: string) => {
        const value = all[key] as Color | undefined;
        const kelvin = l.type === "sky" ? undefined : (all.temperature as number | undefined);
        const rgb = value === undefined ? [0, 0, 0] : lightColor3D(typeof value === "string" ? parseColor(value) : value, kelvin);
        for (const v of rgb) w.f(v * strength);
    };
    w.u(LIGHT[l.type]);
    colour(l.type === "sky" ? "sky" : "color");
    colour("ground");
    w.v3(l.type === "sun" ? sunPlace3D(num("orbit"), num("elevation")) : vec(all.position as VecIn));
    w.v3(vec(all.target as VecIn));
    w.f(num("distance"));
    w.f(num("angle"));
    w.f(num("penumbra"));
    w.u(all.shadow === true ? 1 : 0);
    w.f(num("size"));
    w.f(num("width"));
    w.f(num("height"));
}

function writeCamera(w: Writer, written: CameraData3D, node: string, report: EncodeReport): void {
    const c = fitCamera3D(written);
    for (const message of cameraIssues3D(written)) report.issues?.push({ kind: "data", feature: "3d:camera", message, ...(node && { nodeId: node }) });
    const placement = resolveCameraPlacement(c);
    const lens: Lens3D = c.type === "orthographic" ? {} : c;
    if (lens.lens !== undefined && lens.fov !== undefined) report.issues?.push({ kind: "data", feature: "3d:camera:lens", message: TWO_LENSES, ...(node && { nodeId: node }) });
    w.u(c.type === "orthographic" ? 1 : 0);
    writeTransform(w, { ...c, position: placement.position, lookAt: placement.lookAt });
    w.f(lens.fov);
    w.f(lens.lens ?? LENS_DEFAULTS.lens);
    w.f(lens.sensor ?? LENS_DEFAULTS.sensor);
    w.f(lens.fStop ?? 0);
    const looks = looksAt(c), focus = lens.focus ?? looks ?? Infinity;
    w.u(typeof focus === "number" ? 0 : 1);
    w.v3(typeof focus === "number" ? { x: focus, y: 0, z: 0 } : vec(focus as VecIn));
    w.f(c.type === "orthographic" ? c.frustumHeight : undefined);
    w.f(c.near);
    w.f(c.far);
    w.f(looks);
}

/** How far a camera is from what it looks at, where it says. */
function looksAt(c: CameraData3D | null): number | undefined {
    if (!c) return undefined;
    const { position, lookAt } = resolveCameraPlacement(c);
    if (lookAt === undefined) return c.distance;
    const p = vec(position as VecIn), t = vec(lookAt as VecIn);
    return Math.hypot(p.x - t.x, p.y - t.y, p.z - t.z);
}

/** What of a scene's surroundings the host knows. */
export interface SceneHost {
    /** The id an environment's picture is uploaded under, and the sun taken out of it. */
    panorama?(environment: EnvironmentData3D): { id: number; sun?: SkySun } | null;
    /** Drawn pixels in one of the viewport's. */
    pixelRatio?: number;
    /** A model file, once it is loaded. */
    model?(src: string): ModelFile | null;
    /** Whether the picture at `src` is loaded. A material is drawn as if it hadn't one that isn't. */
    picture?(src: string): boolean;
    /** The gray values of a loaded picture, for a scatter to be masked with. */
    mask?(src: string): MaskPicture | null;
    /** The mesh of a solid. Null where there is none; why is the host's to say. */
    solid?(solid: Solid, node: string, wear?: WearWidths3D | null): SolidMesh | null;
    /** A mesh with its edges and creases measured, for what lies so far from them. */
    worn?(geometry: ModelGeometry, wear: WearWidths3D, most: number, node: string): ModelGeometry;
}

function isHere(texture: Picture3D, host: SceneHost | undefined): boolean {
    const t = resolveTexture3D(texture);
    return !host?.picture || !("src" in t) || host.picture(t.src);
}

interface Surroundings {
    of: EnvironmentData3D;
    weight: number;
    picture?: { id: number; sun?: SkySun };
    /** It stands in for a sky that isn't there, to light the scene and not to be seen. */
    lost?: boolean;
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
        // Why is the loader's to say. Something has to light what has no lights of its own.
        report.unsupported.add("environment-not-loaded");
        return [{ of: { studio: studioData3D(), intensity: of.intensity }, weight, lost: true }];
    }
    if (of.sun && !picture.sun) {
        report.issues?.push({ kind: "missing", feature: `environment:sun:${files}`, message: `The sky "${files}" has no clear sun to make a light of, small and far brighter than all around it (it may be overcast, or hidden): it lights the scene as it is, and casts no shadow. Add a sun light, or leave out \`sun\`.` });
    }
    return [{ of, weight, picture }];
}

function writeStudio(w: Writer, { floor, backdrop, panels }: StudioData3D): void {
    w.color(floor);
    w.color(backdrop);
    w.u(panels.length);
    for (const given of panels) {
        const p = studioPanel3D(given);
        w.v3(vec(p.position as VecIn));
        w.f(p.width);
        w.f(p.height);
        w.f(p.softness);
        w.color(p.color);
        w.f(p.intensity);
    }
}

/** Pictures on a mesh with nothing that says where they lie. */
function missingUvs(g: Geometry3D, materials: readonly Material3D[], node: string, report: EncodeReport): void {
    if (g.type !== "gpu" && !(g.type === "buffer" && !g.uv)) return;
    const uvs = materials.map(uvsOf);
    const say = (at: string, message: string) => materialIssue(report, node, at, message);
    if (g.type === "buffer" && uvs.some((m) => m.read)) {
        say("maps.projection", "This mesh has no UVs, so its pictures have no place on it: add `projection: \"object\"` and a `size` in metres to `maps`, which needs none, or give the geometry `uv`.");
    }
    if (g.type === "gpu" && uvs.some((m) => m.measured)) {
        say("maps.size", "The UVs of a mesh that a GPU program makes can't be measured: they are taken to be metres. Have the program write them so, or use `projection: \"object\"`.");
    }
}

/** A name in `parts` that nothing on the mesh has. */
function unknownParts(g: Geometry3D, parts: object, node: string, report: EncodeReport): void {
    const names = partNames(g);
    if (!names) return;
    for (const name of Object.keys(parts)) {
        if (names.includes(name) || partNames(g, true)!.includes(name)) continue;
        report.issues?.push({ kind: "missing", feature: `mesh:part:${name}`, message: `\`parts\` names "${name}", but nothing on this mesh is called that. ${namesHave(name, names, "solid" in g)}`, ...(node && { nodeId: node }) });
    }
}

type ModelOp3D = Extract<Scene3DOp, { kind: "model" }>;

/** What a node's own drawing calls its parts, for what is drawn inside it and belongs to one. */
interface NodeScope {
    node: string;
    above: NodeScope | null;
    names: Set<string>;
    solid: boolean;
    /** Something of it is not there to ask yet. */
    unknown: boolean;
    /** How many scopes are open around its own space. */
    depth: number;
    /** What it draws, and where in it, for a scatter to cover. */
    drew: { of: Geometry3D | ModelOp3D; at: Matrix4 }[];
}

/** Geometry before solids were values, which a stored document may still hold. */
const SHAPES = new Set(["box", "sphere", "cylinder", "cone", "torus", "torusKnot", "capsule", "polyhedron", "plane", "circle", "ring", "lathe", "tube", "extrude"]);
const GEOMETRIES = new Set(["solid", "buffer", "parametric", "edges", "wireframe", "modelGeometry", "gpu"]);

function unknownGeometry(type: string, node: string): RenderIssue {
    const instead = SHAPES.has(type)
        ? `Write \`Solid.${type}(…)\` in code, or \`{ "type": "solid", "v": 1, "root": "a", "nodes": { "a": { "op": "${type}", … } } }\` in a document.`
        : "It can be a `Solid`, or one of those `Geo` makes.";
    return { kind: "data", feature: `3d:geometry:${type}`, message: `Nothing is drawn for a geometry of type "${type}", as there is none. ${instead}`, ...(node && { nodeId: node }) };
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
    textures?.begin();
    programs?.table.begin();
    const shaders = new ShaderWriter(w, programs?.host, programs?.table, (t) => {
        const picture = isPicture3D(t);
        const bound = textures !== undefined && picture && isHere(t, host);
        if (!textures || !picture) report.unsupported.add("texture:map");
        w.u(bound ? 1 : 0);
        if (bound) writePicture(w, t, colorTexels(t), textures);
    }, gpuSampler, report);
    const glass: NonNullable<MaterialContext["glass"]> = { any: false };
    const root: ShaderScope3D = { node: "", time: scene.elapsed ?? 0 };
    const at: ShaderScope3D[] = [root];
    const ctx = (): MaterialContext => ({ shaders, at: at[at.length - 1], textures, report, glass, here: (t) => isHere(t, host) });
    // The node scopes the ops sit in (core puts the node id on a push's `key`).
    const scopes: string[] = [""];
    let within: NodeScope = { node: "", above: null, names: new Set(), solid: false, unknown: false, depth: 0, drew: [] };
    const opened: NodeScope[] = [within];
    const abouts: { name: string; node: string; of: NodeScope | null }[] = [];
    const named = (g: Geometry3D, parts: object | undefined) => {
        if (parts && g !== NOTHING) unknownParts(g, parts, ctx().at.node, report);
        if (g === NOTHING) within.unknown = true;
        if ("solid" in g) within.solid = true;
        for (const name of partNames(g) ?? []) within.names.add(name);
    };
    const gpuArguments = (g: Geometry3D) => {
        if (g.type === "gpu") shaders.ref(g.indirect, ctx().at);
    };
    const loaded = (src: string): ModelFile | null => {
        const file = host?.model?.(src) ?? null;
        if (!file) report.unsupported.add("model-not-loaded");
        for (const what of file?.unread ?? []) report.unsupported.add(`model:${src}:${what}`);
        return file;
    };
    /** A geometry out of a model file, or one the modeler makes, as the buffers it is, wherever it sits. */
    const resolved = (g: Geometry3D, wear: WearWidths3D | null = null): Geometry3D => {
        if (g.type === "edges" || g.type === "wireframe") {
            const source = resolved(g.source);
            return source === g.source ? g : { ...g, source };
        }
        if (g.type === "solid") {
            const solid = solidOf(g);
            if (solid.plain() && !wear) return g;
            if (!host?.solid) report.unsupported.add("solid");
            return host?.solid?.(wear ? solid.faced() : solid, ctx().at.node, wear && wearAt(wear)) ?? (solid.plain() ? g : NOTHING);
        }
        if (!GEOMETRIES.has(g.type)) {
            (report.issues ??= []).push(unknownGeometry(String((g as { type: unknown }).type), ctx().at.node));
            return NOTHING;
        }
        if (g.type === "buffer") {
            const short = shortOf(g);
            if (short.length === 0) return g;
            const n = Math.floor(g.position.length / 3), { node } = ctx().at;
            for (const k of short) {
                const feature = `3d:buffer:${k}`;
                if (report.issues?.some((said) => said.feature === feature && (said.nodeId ?? "") === node)) continue;
                (report.issues ??= []).push({ kind: "data", feature, message: `This mesh is drawn without its \`${k}\`: it has ${n} vertices and \`${k}\` ${g[k]!.length} numbers, not ${EACH[k]} for each.`, ...(node && { nodeId: node }) });
            }
            return { ...g, ...Object.fromEntries(short.map((k) => [k, undefined])), ...(short.includes("normal") && { computeNormals: true }) };
        }
        if (g.type !== "modelGeometry") return g;
        const file = loaded(g.src);
        return (file && modelGeometry(file, g.node)) ?? NOTHING;
    };
    const worn = (g: BufferGeometry3D, wear: WearWidths3D | null, unit = 1, most = MOST_WORN): BufferGeometry3D => (wear && host?.worn?.(g, wearAt(wear, unit), most, ctx().at.node)) || g;
    /** What of a mesh's materials lies on its edges and creases. Lines have none. */
    const wears = (material: Material3D, parts: MaterialParts3D = {}): WearWidths3D | null => (material?.wireframe ? null : wearWidths3D(material, ...Object.values(parts).map((part) => partMaterial3D(material, part))));
    const geometry = (given: Geometry3D, kind: string, wear: WearWidths3D | null = null): Geometry3D => {
        let g = resolved(given, wear);
        if (wear && g !== NOTHING && !("wear" in g)) {
            if (g.type === "buffer" || g.type === "parametric") g = worn(g.type === "buffer" ? g : evaluateParametric(g), wear);
            else if (g.type === "gpu") materialIssue(report, ctx().at.node, "layers", "The triangles of a mesh that a GPU program makes can't be looked at, so nothing lies on its `\"edges\"` and `\"creases\"`: use another `where` for the layer.");
        }
        if (g.type === "gpu") {
            w.u(GPU);
            shaders.ref(g.vertices, ctx().at);
            shaders.ref(g.indices, ctx().at);
            w.u(g.count ?? 0);
            w.u(g.bounds ? 1 : 0);
            if (g.bounds) { w.v3(vec(g.bounds.min)); w.v3(vec(g.bounds.max)); }
        } else if (geometries) {
            w.u(REF);
            w.u(geometries.drawn(geometries.ref(g, scopes[scopes.length - 1], kind, report), ctx().at.node));
        } else writeGeometry(w, g, report);
        return g;
    };
    /** What a mesh of `g` is made of, and each part of it that is something else. */
    const surface = (g: Geometry3D, material: Material3D, parts: MaterialParts3D = {}) => {
        writeMaterial(w, material, ctx());
        const list = Object.entries(parts);
        missingUvs(g, [material, ...list.map(([, part]) => partMaterial3D(material, part))], ctx().at.node, report);
        w.u(list.length);
        for (const [name, part] of list) {
            writeText(w, name);
            writeMaterial(w, partMaterial3D(material, part), ctx(), { name, mesh: material });
        }
    };
    const misfit = (parts: Readonly<Record<string, unknown>> = {}) => {
        for (const [name, given] of Object.entries(parts)) {
            const instead = typeof given === "string" ? ` Write \`{ fill: ${JSON.stringify(given)} }\` for a colour.` : given === false ? " Leave it `undefined` where there is none." : "";
            materialIssue(report, ctx().at.node, `parts.${name}`, `\`parts.${name}\` is ${JSON.stringify(given)}, which is no material, and is left out.${instead}`);
        }
    };
    if (scene.issues.length > 0) (report.issues ??= []).push(...scene.issues);
    w.u(MAGIC);
    w.u(VERSION);

    const tone = scene.toneSettings();
    w.u(TONE[tone?.mapping ?? "neutral"] ?? TONE.neutral);
    w.f(2 ** (tone?.exposure ?? 0));
    const shadows = scene.shadowSettings();
    w.u(shadows?.enabled === true ? 1 : 0);
    w.u(shadows?.quality === "low" ? 0 : shadows?.quality === "high" ? 2 : 1);
    const fog = scene.fogDescriptor();
    w.u(!fog ? 0 : fog.density !== undefined ? 2 : 1);
    w.color(fog?.color);
    const haze = fogLengths3D(looksAt(scene.cameraDescriptor()) ?? 5);
    w.f(fog?.near ?? haze.near);
    w.f(fog?.far ?? haze.far);
    w.f(fog?.density);
    const env = scene.environmentDescriptor();
    const surroundings = (env?.blend ? [[env.blend.from, 1 - env.blend.amount], [env, env.blend.amount]] as const : env ? [[env, 1]] as const : [])
        .flatMap(([e, weight]) => writable(e, weight, host, report));
    w.u(env?.background && !surroundings.some((s) => s.lost) ? 1 : 0);
    w.f(env?.blur);
    w.u(surroundings.length);
    for (const { of, weight, picture } of surroundings) {
        w.u(of.shader ? 2 : picture ? 1 : 0);
        w.f(of.intensity);
        w.f(weight);
        w.v3(vec(of.rotation as VecIn));
        w.f(of.shadow);
        if (of.shader) shaders.shader("sky", of.shader, root);
        else if (picture) {
            w.u(picture.id);
            w.u(picture.sun ? 1 : 0);
            if (picture.sun) for (const v of [...picture.sun.direction, ...picture.sun.color]) w.f(v);
        } else writeStudio(w, studioData3D(of.studio));
    }
    // v14: something to stand on. Under all there is: what the renderer sees, unless that moves.
    const ground = scene.groundLevel(), indirect = scene.indirectSettings();
    w.u(ground === null ? 0 : 1);
    if (ground !== null) {
        const rest = ground === "auto" && (shadows?.enabled === true || indirect) ? scene.atRest() : null;
        const there = (g: Geometry3D) => { const found = resolved(g); return found === NOTHING ? null : found; };
        w.f(ground !== "auto" ? ground : rest ? Math.min(lowestAtRest(rest, { geometry: there, model: (src) => host?.model?.(src) ?? null }) ?? 0, 0) : undefined);
    }
    // v17: indirect light. v19: its reach, and how much of the renderer's own comes on top.
    w.u(indirect ? 1 : 0);
    if (indirect) {
        const { reach, ownReach = reach === undefined ? 1 : 0, strength, bounce } = indirect;
        for (const v of [reach ?? 0, ownReach, strength, bounce]) w.f(v);
    }
    // v5: volumetric fog, post.
    w.u(fog?.shader ? 1 : 0);
    if (fog?.shader) {
        shaders.shader("air", fog.shader, root);
        w.u(fog.steps ?? 48);
        w.f(fog.reach);
    }
    // A stored pass of a type this renderer has no code for would otherwise leave the count and the words disagreeing.
    const post = scene.postEffects().filter((p) => {
        if (POST_TYPES.has(p.type)) return true;
        const gone = NO_PASS[(p as { type: string }).type];
        if (gone) report.issues?.push({ kind: "data", feature: `3d:post:${(p as { type: string }).type}`, message: gone });
        else report.unsupported.add(`post:${p.type}`);
        return false;
    });
    w.u(post.length);
    for (const p of post) {
        if (p.type === "shader") { w.u(0); shaders.shader("post", p, root); }
        else if (p.type === "bloom") { w.u(1); w.f(p.threshold); w.f(p.strength); w.f(p.radius); }
        else if (p.type === "outline") { w.u(4); w.color(p.color); w.f((p.thickness ?? 2) * (host?.pixelRatio ?? 1)); }
        else if (p.type === "ssr") { w.u(5); w.f(p.strength); w.f(p.reach); w.f(p.thickness); }
    }

    const keys: string[] = [];
    const ops = scene.ops().filter((op) => {
        if (op.kind === "push") keys.push(op.transform?.key ?? keys.at(-1) ?? "");
        else if (op.kind === "pop") keys.pop();
        return op.kind !== "light" || lit(op.light, keys.at(-1) ?? "", report);
    });
    // Where the scopes stand, only for scenes that ask.
    const scattering = ops.some((op) => op.kind === "scatter");
    const locals: Matrix4[] = [], worlds: Matrix4[] = [identity4()];
    const drew = (of: Geometry3D | ModelOp3D, t: Transform3D | undefined) => {
        if (scattering) within.drew.push({ of, at: multiply4(through(locals.slice(within.depth)) ?? identity4(), transformMatrix4(t, worlds[worlds.length - 1])) });
    };
    /** The triangles of a geometry, whatever it is. */
    const meshOf = (g: Geometry3D): BufferGeometry3D | null => {
        const made = g.type === "solid" ? host?.solid?.(solidOf(g), ctx().at.node) ?? null : resolved(g);
        if (!made && !host?.solid) report.unsupported.add("solid");
        if (!made || made === NOTHING) return null;
        if (made.type === "parametric") return evaluateParametric(made);
        return made.type === "buffer" ? made : null;
    };
    const scatters = geometries?.scatters ?? new ScatterTable();
    /** Copies over a surface: how many draws it took. */
    const scatter = (op: ScatterOp3D): number => {
        const { node, time } = ctx().at, options = op.options;
        const say = (what: string, message: string, kind: RenderIssue["kind"] = "data") => {
            const feature = `3d:scatter:${what}`;
            if (!report.issues?.some((said) => said.feature === feature && said.message === message && (said.nodeId ?? "") === node)) (report.issues ??= []).push({ kind, feature, message, ...(node && { nodeId: node }) });
        };
        const plan = resolveScatter3D(options, op.things, say);
        if (op.things.length === 0) say("things", "Nothing is scattered: `things` has none. Give it a geometry and a fill, as in `{ geometry: Solid.sphere({ radius: 0.02 }), fill: \"#888\" }`.");

        const things = op.things.map((thing) => {
            if (thing.src !== undefined) {
                const file = loaded(thing.src);
                return { meshes: file ? modelMeshes(file, thing.parts).map((m) => ({ ...m, parts: undefined, given: null })) : [], missing: !file };
            }
            const g = thing.geometry;
            if (!g || g.type === "gpu" || g.type === "edges" || g.type === "wireframe") {
                say("things", g ? `A thing's geometry is of type "${g.type}", which can't be scattered: it takes a \`Solid\`, a mesh or a model.` : "A thing has neither a `geometry` nor a model's `src`, and is left out.");
                return { meshes: [], missing: false };
            }
            const mesh = meshOf(g);
            return { meshes: mesh ? [{ mesh, material: thing.material, parts: thing.parts, given: g }] : [], missing: !mesh };
        });
        const feet = things.map(({ meshes }) => {
            const all = meshes.map((m) => scatters.measure(m.mesh));
            const most = (pick: (m: (typeof all)[number], k: number) => number, of: (...v: number[]) => number) => [0, 1, 2].map((k) => (all.length > 0 ? of(...all.map((m) => pick(m, k))) : 0)) as [number, number, number];
            const area = all.reduce((sum, m) => sum + m.fine, 0);
            return { min: most((m, k) => m.min[k], Math.min), max: most((m, k) => m.max[k], Math.max), fine: all.length > 0 ? area / all.length : 0 };
        });

        // A surface that isn't there yet is waited for, and so is a thing, as its size says where the others have room.
        const world = worlds[worlds.length - 1], own = op.transform && transformMatrix4(op.transform, world);
        let on: SurfaceMesh[] | null = null;
        if (op.on) {
            const { type } = op.on;
            if (type === "gpu" || type === "edges" || type === "wireframe") {
                say("on", `The surface is of type "${type}", which only the GPU or no one knows the triangles of: scatter on a \`Solid\`, a mesh or a model.`);
                return 0;
            }
            const mesh = meshOf(op.on);
            if (!mesh) return 0;
            on = [{ mesh, at: own ?? null }];
        } else if (!plan.along) {
            // What this node drew before, or else the nearest around it that draws something.
            let of: NodeScope | null = within;
            while (of && of.drew.length === 0) of = of.above;
            if (!of) {
                say("on", "There is nothing to scatter on: put this node inside the one that draws the surface, or give the surface as `on`.");
                return 0;
            }
            const back = invert4(through(locals.slice(of.depth)) ?? identity4());
            if (!back) return 0;
            const list: SurfaceMesh[] = [];
            for (const { of: thing, at } of of.drew) {
                const inside = multiply4(back, at), placed = own ? multiply4(own, inside) : inside;
                if ("kind" in thing) {
                    const file = loaded(thing.src);
                    if (!file) return 0;
                    for (const { mesh } of modelMeshes(file)) list.push({ mesh, at: placed });
                } else if (thing.type !== "gpu" && thing.type !== "edges" && thing.type !== "wireframe") {
                    const mesh = meshOf(thing);
                    if (!mesh) return 0;
                    list.push({ mesh, at: placed });
                }
            }
            on = list;
        }
        if (things.some((t) => t.missing)) return 0;
        if (op.part && on) {
            const names = [...new Set(on.flatMap((s) => partNames(s.mesh) ?? []))];
            if (!names.includes(op.part)) {
                say("part", `\`part\` is "${op.part}", but nothing on the surface is called that. ${namesHave(op.part, names, on.some((s) => "solid" in s.mesh))}`, "missing");
                return 0;
            }
        }
        const lengths = [0, 4, 8].map((c) => Math.hypot(world[c], world[c + 1], world[c + 2]));
        if (Math.max(...lengths) > Math.min(...lengths) * 1.05) {
            say("scale", "Something around this scatter is scaled by more along one axis than another, which stretches every copy and what counts as a square metre. Scale the surface itself, or give it its real size.");
        }

        const picture = (mask: ScatterMask3D): MaskPicture | null => {
            if (!("picture" in mask)) return null;
            if (typeof mask.picture !== "string") return rowsPicture(mask.picture);
            return host?.mask?.(mask.picture) ?? null;
        };
        const { sets, of } = scatters.copies(`${scopes[scopes.length - 1]}|${nthScatter++}`, plan, feet, on, op.part ?? "", picture);
        const round = (n: number) => Math.round(n).toLocaleString("en-US");
        if (of.over !== undefined) say("density", `This scatter asks for about ${round(of.over)} copies, and ${round(of.count)} are drawn: ${round(MOST_SCATTERED)} is the most there are. Lower \`density\`, cover less with a \`mask\`, or scatter larger things, such as a tuft for a blade.`);
        else if (of.short !== undefined) say("count", `This scatter asks for ${round(of.short)} copies, and only ${round(of.count)} find a place${plan.spacing !== undefined ? " that far apart" : ""} where its slope, height, mask and edge let them.`);
        else if (of.count === 0 && (plan.density ?? 1) > 0) say("nowhere", "No copy finds a place on this surface: see its size against the density, and its `slope`, `height`, `mask` and `edge`.");

        let draws = 0;
        things.forEach(({ meshes }, i) => {
            const set = sets[i], foot = feet[i];
            if (!set || set.count === 0) return;
            const height = foot.max[1] - foot.min[1], long = Math.max(height, foot.max[0] - foot.min[0], foot.max[2] - foot.min[2]);
            const { wind } = plan;
            for (const { mesh, material, parts, given } of meshes) {
                const lods: { mesh: BufferGeometry3D; error: number }[] = [{ mesh, error: 0 }];
                const faces = (g: BufferGeometry3D) => (g.index?.length ?? g.position.length / 3) / 3;
                if (given && (given.type !== "solid" || faces(mesh) > 64)) for (const level of levelsOf(given)) {
                    // What there is to say of a thing was said of itself.
                    const said = report.issues?.length ?? 0;
                    const simpler = level.geometry.type === "buffer" ? level.geometry : host?.solid?.(level.geometry, node);
                    if (report.issues) report.issues.length = said;
                    if (simpler && faces(simpler) > 0 && faces(simpler) < faces(lods[lods.length - 1].mesh) * 0.6) lods.push({ mesh: simpler, error: level.error });
                }
                lods.forEach((lod, k) => {
                    w.u(13);
                    w.u(set.id);
                    w.f(lod.error * set.size);
                    w.f((lods[k + 1]?.error ?? 0) * set.size);
                    w.f(foot.min[1]);
                    w.f(height);
                    w.f(long * set.size);
                    w.f(foot.fine * set.size);
                    w.u(foot.fine < height * 0.25 ? 1 : 0);
                    w.f(plan.grow);
                    for (const v of [wind.direction, wind.strength, wind.speed, wind.gust, time]) w.f(v);
                    w.u(set.fresh ? 1 : 0);
                    if (set.fresh) {
                        w.u(set.count);
                        w.floats(set.data);
                        w.u(set.cells.length);
                        for (const c of set.cells) {
                            w.u(c.first);
                            w.u(c.count);
                            w.floats(c.min);
                            w.floats(c.max);
                        }
                        set.fresh = false;
                    }
                    w.v3({ x: set.size, y: set.size, z: set.size });
                    const drawn = geometry(worn(lod.mesh, wears(material, parts), set.size, MOST_WORN_COPIES[Math.min(k, MOST_WORN_COPIES.length - 1)]), `scatter${k}`);
                    surface(drawn, material, parts);
                    if (k === 0 && parts) unknownParts(drawn, parts, node, report);
                    writeTransform(w, op.transform && { visible: op.transform.visible, shadow: op.transform.shadow, renderOrder: op.transform.renderOrder }, report);
                    draws++;
                });
            }
        });
        op.things.forEach((thing) => misfit(thing.misfits));
        return draws;
    };
    let nthScatter = 0;
    const counted = w.n;
    let count = ops.length;
    w.u(count);
    for (const op of ops) {
        switch (op.kind) {
            case "push": {
                const key = (op.transform as { key?: unknown } | undefined)?.key;
                scopes.push(key === undefined ? `${scopes[scopes.length - 1]}/${scopes.length}` : String(key));
                at.push({ node: key === undefined ? "" : String(key), time: (op.transform as { time?: number } | undefined)?.time ?? at[at.length - 1].time });
                if (key !== undefined) within = { node: String(key), above: within, names: new Set(), solid: false, unknown: false, depth: scopes.length - 1, drew: [] };
                opened.push(within);
                if (scattering) {
                    locals.push(transformMatrix4(op.transform, worlds[worlds.length - 1]));
                    worlds.push(multiply4(worlds[worlds.length - 1], locals[locals.length - 1]));
                }
                w.u(1); writeTransform(w, op.transform, report);
                break;
            }
            case "pop":
                if (scopes.length > 1) { scopes.pop(); at.pop(); opened.pop(); locals.pop(); if (worlds.length > 1) worlds.pop(); within = opened[opened.length - 1]; }
                w.u(2);
                break;
            case "light":
                w.u(3); writeLight(w, op.light);
                break;
            case "camera": w.u(4); w.f(op.shot ?? 0); writeCamera(w, op.camera, ctx().at.node, report); break;
            case "mesh": {
                w.u(5);
                const g = geometry(op.geometry, op.kind, wears(op.material, op.parts));
                surface(g, op.material, op.parts);
                misfit(op.misfits);
                if (op.about === undefined) { named(g, op.parts); drew(op.geometry, op.transform); }
                else abouts.push({ name: op.about, node: ctx().at.node, of: within.above });
                gpuArguments(op.geometry);
                writeTransform(w, op.transform, report);
                break;
            }
            case "instances": {
                w.u(6);
                const g = geometry(op.geometry, op.kind, wears(op.material, op.parts));
                surface(g, op.material, op.parts);
                misfit(op.misfits);
                named(g, op.parts);
                gpuArguments(op.geometry);
                writeTransform(w, op.transform, report);
                w.u(op.instances.length);
                for (const t of op.instances) writeTransform(w, t, report);
                const colors = op.colors ?? [];
                w.u(colors.length);
                for (const c of colors) {
                    const [r, g, b, a] = typeof c === "string" ? parseColor(c) : (c as readonly number[]);
                    w.f(r); w.f(g); w.f(b); w.f(a ?? 1);
                }
                break;
            }
            case "points":
                w.u(7); geometry(op.geometry, op.kind); writeMaterial(w, op.material, ctx());
                gpuArguments(op.geometry);
                writeTransform(w, op.transform, report);
                break;
            case "line":
                w.u(8); geometry(op.geometry, op.kind); writeMaterial(w, op.material, ctx());
                w.u(op.mode === "segments" ? 1 : op.mode === "loop" ? 2 : 0);
                gpuArguments(op.geometry);
                writeTransform(w, op.transform, report);
                break;
            case "sprite":
                w.u(9); writeMaterial(w, op.material, ctx()); writeTransform(w, op.transform, report);
                break;
            case "particles":
                w.u(11);
                geometry(op.geometry, op.kind);
                writeMaterial(w, op.material, ctx());
                w.u(op.count);
                w.u(op.sort === "depth" ? 1 : 0);
                w.f(op.soft);
                shaders.ref(op.from, ctx().at);
                shaders.ref(op.indirect, ctx().at);
                writeTransform(w, op.transform, report);
                break;
            case "volume":
                w.u(12);
                w.f(op.width); w.f(op.height); w.f(op.depth);
                writeMaterial(w, op.material, ctx());
                writeTransform(w, op.transform, report);
                break;
            case "scatter": count += scatter(op) - 1; break;
            case "model": {
                w.u(10); writeTransform(w, op.transform, report);
                drew(op, op.transform);
                misfit(op.misfits);
                const file = loaded(op.src);
                if (!file && /\.obj(?:$|[?#])/i.test(op.src)) report.issues?.push({ kind: "data", feature: "3d:model:obj", message: `"${op.src}" is an OBJ file, and only glTF models load, as .glb or .gltf: convert it.`, ...(ctx().at.node && { nodeId: ctx().at.node }) });
                const parts = file ? poseModel(file, op.animation, op.parts) : [];
                w.u(parts.length);
                for (const p of parts) {
                    const { kind } = p.primitive;
                    const g = kind === "mesh" ? worn(p.primitive.geometry, wears(p.material), unitOf(p.unit)) : p.primitive.geometry;
                    w.u(kind === "points" ? 1 : kind === "segments" ? 2 : 0);
                    if (geometries) { w.u(REF); w.u(geometries.drawn(geometries.model(g), ctx().at.node)); }
                    else writeBuffer(w, g);
                    if (kind === "mesh") missingUvs(g, [p.material], ctx().at.node, report);
                    writeMaterial(w, p.material, ctx());
                    w.floats(p.unit);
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
    w.set(counted, count);
    for (const { name, node, of } of abouts) {
        if (of?.unknown || of?.names.has(name)) continue;
        const message = `\`part\` is "${name}", but nothing the node around it draws is called that. ${namesHave(name, [...(of?.names ?? [])], of?.solid ?? false)}`;
        report.issues?.push({ kind: "missing", feature: `part:${name}`, message, ...(node && { nodeId: node }) });
    }
    if (geometries) geometries.end(w);
    else w.u(0);
    shaders.programs(programs ? scene.sims() : []);
    const gone = textures?.end() ?? [];
    w.u(gone.length);
    w.words(gone);
    const { under } = scene;
    if ((glass.any || indirect) && under) {
        if (under.color !== undefined) {
            const [r, g, b, a = 1] = typeof under.color === "string" ? parseColor(under.color) : under.color;
            w.color([r, g, b, a * under.opacity]);
        }
        else if (glass.tinted !== undefined && !env?.background) {
            materialIssue(report, glass.tinted, "glass.tint", "Glass colours what the scene has behind it, and a canvas's `fill` where that is a plain colour. This `fill` is a picture or a pattern: where only that is behind, it shows darker and without the glass's colour. Put it into the scene, on a wide `plane3d` far back, or as the environment's background.");
        }
    }
    return w.result();
}
