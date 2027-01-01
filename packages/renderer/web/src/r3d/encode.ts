// Encodes core's Scene3D into the word stream ms-render3d decodes
// (crates/render3d/src/scene/read.rs; format in docs-3d-renderer.md).
//
// The encoder stays thin: it writes the descriptors' own values (NaN for an
// unset number, so the renderer applies its defaults), parses colours
// with core's parseColor (gamma-encoded sRGB; the renderer linearizes), and
// calls core's own helpers where core already owns the answer: camera
// placement, solids (a plain shape goes as its numbers, see solids.ts) and
// parametric surfaces (evaluated to buffers here).

import {
    bladeFoot3D, partMaterial3D, evaluateParametric, parseColor, solidOf,
    cameraIssues3D, fitCamera3D, fitLight3D, fogLengths3D, LENS_DEFAULTS, isParallel3D, lightColor3D, lightIssues3D, lightScripts3D, NO_PASS, resolveCameraPlacement, sunPlace3D, TWO_LENSES, wholeLight3D,
    type Lens3D, type LightType3D, type BufferGeometry3D, type CameraData3D, type Color, type EnvironmentData3D, type Geometry3D,
    type LightData3D, type Material3D, type MaterialParts3D, type RenderIssue, type RenderSurface, type Scene3D, type Scene3DOp, type Solid,
    onFolds3D, surfacesOf3D,
    isFlat3D, type Instances3DInput, type ScatterOp3D,
    resolveTexture3D, shadowCasts, shadowIssue3D, shadowReceives, studioData3D, studioPanel3D, toneOf, type Shadow3D, type StudioData3D, type ToneData3D, type Transform3D,
} from "@motionscript/core";
import { drawsIn } from "./chosen";
import { CopyTable } from "./copies";
import type { ModelFile, ModelGeometry } from "./gltf";
import { lowestAtRest } from "./ground";
import { type Motion3D, type Move3D, Moves } from "./moves";
import { materialIssue, uvsOf, writeMaterial, type MaterialContext } from "./materials";
import { modelGeometry, poseModel } from "./model";
import { castsWritten, type ProgramHost, type ProgramTable, type ShaderScope3D, ShaderWriter } from "./programs";
import { namesHave, partNames, writeParts, writePlain, writeText, type SolidMesh } from "./solids";
import { rowsPicture, type MaskPicture } from "./scatter";
import { Nearby, Scopes } from "./nearby";
import { hostMeshes, levelsOf, meshIn, posed, ScatterTable, stand, type Drawn, type KeptCopies, type Reading } from "./scattered";
import type { SkySun } from "./sun";
import { colorTexels, gpuSampler, isPicture3D, writePicture, type Picture3D, type TextureTable } from "./textures";

export const MAGIC = 0x52334431;
export const VERSION = 44;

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
const NO_TONE = 0;
const TONE: Record<ToneData3D["type"], number> = { linear: 1, reinhard: 2, cineon: 3, aces: 4, agx: 5, neutral: 6, shader: 7 };
const BUFFER = 9, EDGES = 14, WIREFRAME = 15, REF = 16, GPU = 17, MOVED = 19;
const POST_TYPES: ReadonlySet<string> = new Set(["shader", "bloom", "outline", "ssr"]);
const LIGHT: Record<LightType3D, number> = { ambient: 0, sky: 1, sun: 2, lamp: 3, spot: 4, softBox: 5, shader: 4 };

/** What a scene recorded that this encoder or the renderer does not draw yet. */
export interface EncodeReport {
    unsupported: Set<string>;
    /** User shaders' own problems, with the node that drew them. */
    issues?: RenderIssue[];
    /** What each op of the stream draws meshes with, by its place in it, for whoever asks what is where. */
    drawn?: Map<number, DrawnMaterials>;
}

/** The materials one op of the stream draws with, in order, and the node that drew it. */
export interface DrawnMaterials {
    node: string;
    materials: { part?: string; material: Material3D }[];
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
    v3(v: Vec): void {
        this.room(3);
        const { f32, n } = this;
        f32[n] = v.x; f32[n + 1] = v.y; f32[n + 2] = v.z;
        this.n = n + 3;
    }
    vec(v: VecIn): void {
        this.room(3);
        const { f32, n } = this;
        if (v === undefined || typeof v === "number") f32[n] = f32[n + 1] = f32[n + 2] = v ?? 0;
        else if (Array.isArray(v)) { f32[n] = v[0] ?? 0; f32[n + 1] = v[1] ?? 0; f32[n + 2] = v[2] ?? 0; }
        else { const o = v as Vec; f32[n] = o.x ?? 0; f32[n + 1] = o.y ?? 0; f32[n + 2] = o.z ?? 0; }
        this.n = n + 3;
    }
    floats(a: ArrayLike<number>, n = a.length): void {
        this.room(n);
        if (n === a.length) this.f32.set(a, this.n);
        else for (let i = 0; i < n; i++) this.f32[this.n + i] = a[i];
        this.n += n;
    }
    words(a: ArrayLike<number>): void {
        this.room(a.length);
        this.u32.set(a, this.n);
        this.n += a.length;
    }
    color(c: Color | undefined): void {
        if (c === undefined) { this.u(0); this.f(0); this.f(0); this.f(0); this.f(0); return; }
        const [r, g, b, a] = typeof c === "string" ? parseColor(c) : (c as readonly number[]);
        this.u(1); this.f(r); this.f(g); this.f(b); this.f(a ?? 1);
    }
    result(): Uint32Array { return this.u32.slice(0, this.n); }
    /** The words themselves, until more are written. */
    view(): Uint32Array { return this.u32.subarray(0, this.n); }
    /** The words from `from` on as one number, mostly another for others. */
    hash(from: number): number {
        let h = 0x811c9dc5;
        for (let i = from; i < this.n; i++) h = Math.imul(h ^ this.u32[i], 0x01000193) ^ (h >>> 15);
        return h;
    }
    /** Whether the words from `from` on are `those`. */
    holds(from: number, those: Uint32Array): boolean {
        if (this.n - from !== those.length) return false;
        for (let i = 0; i < those.length; i++) if (this.u32[from + i] !== those[i]) return false;
        return true;
    }
    /** A copy of the words from `from` on. */
    slice(from: number): Uint32Array { return this.u32.slice(from, this.n); }
    set(i: number, v: number): void { this.u32[i] = v >>> 0; }
    setF(i: number, v: number): void { this.f32[i] = v; }
    append(other: Writer, from = 0, to = other.n): void {
        this.room(to - from);
        this.u32.set(other.u32.subarray(from, to), this.n);
        this.n += to - from;
    }
}

/** Whether a mesh casts, receives, both or neither. */
const shadowCode = (shadow: Shadow3D): number => {
    const casts = shadowCasts(shadow), receives = shadowReceives(shadow);
    return casts ? (receives ? 1 : 2) : receives ? 3 : 0;
};

function writeTransform(w: Writer, t: Transform3D | undefined, report?: EncodeReport, move?: Move3D): void {
    if (!t) {
        if (!move?.was) { w.u(0); return; }
        t = {};
    }
    let flags = 0;
    if (t.position !== undefined) flags |= 1;
    if (t.rotation !== undefined) flags |= 2;
    if (t.quaternion !== undefined) flags |= 4;
    if (t.scale !== undefined) flags |= 8;
    if (t.lookAt !== undefined) flags |= 16;
    if (t.visible === false) flags |= 32;
    const wrong = shadowIssue3D(t.shadow);
    if (wrong) wrongShadow(report, `A mesh's \`shadow\`: ${wrong} It casts and receives as if there were none.`);
    // Told nothing, what gives light casts none.
    const shadow = wrong || t.shadow == null || (typeof t.shadow === "object" && t.shadow.cast === undefined && t.shadow.receive !== false) ? undefined : t.shadow;
    if (shadow !== undefined) flags |= 64;
    if (t.renderOrder !== undefined) flags |= 128;
    if (move?.was) flags |= 256;
    if (move?.blur) flags |= 512;
    w.u(flags);
    if (flags & 1) w.vec(t.position as VecIn);
    if (flags & 2) {
        w.vec(t.rotation as VecIn);
        w.u(EULER[(t.rotation as { order?: string }).order ?? "XYZ"] ?? 0);
    }
    if (flags & 4) { const q = t.quaternion!; w.f(q.x); w.f(q.y); w.f(q.z); w.f(q.w); }
    if (flags & 8) w.vec(t.scale as VecIn);
    if (flags & 16) w.vec(t.lookAt as VecIn);
    if (flags & 64) w.u(shadowCode(shadow!));
    if (flags & 128) w.f(t.renderOrder);
    if (flags & 256) {
        const { position, rotation, quaternion, scale, lookAt } = move!.was!;
        writeTransform(w, { position, rotation, quaternion, scale, lookAt });
    }
    if (flags & 512) w.floats(move!.blur!);
}

/** A count and each place, or as flat arrays: the count, how many numbers a scale is, whether they turn, and the arrays. */
function writePlaces(w: Writer, of: Instances3DInput, report: EncodeReport): void {
    if (!isFlat3D(of)) {
        w.u(0); w.u(of.length);
        for (const t of of) writeTransform(w, t, report);
        return;
    }
    const { positions, rotations, scales } = of, n = positions.length / 3;
    w.u(1); w.u(n); w.u(n && scales ? scales.length / n : 0); w.u(rotations ? 1 : 0);
    w.floats(positions);
    if (rotations) w.floats(rotations);
    if (scales) w.floats(scales);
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

/** `lit`: its normals are worked out where it has none. `stays`: it is of a kind that never changes, a model file's or a solid's. */
function writeBuffer(w: Writer, b: BufferGeometry3D, lit = true, stays = false): void {
    const n = Math.floor(b.position.length / 3);
    const { skin, morphs, second, prepared } = b as ModelGeometry;
    const flags = (b.normal ? 1 : 0) | (b.uv ? 2 : 0) | (b.color ? 4 : 0) | (b.index ? 8 : 0)
        | (lit && !b.normal ? 16 : 0) | (skin ? 32 : 0) | (morphs?.length ? 64 : 0) | (b.parts?.length ? 128 : 0) | (second ? 256 : 0) | (stays ? 512 : 0) | (prepared ? 1024 : 0);
    w.u(BUFFER);
    w.u(flags);
    w.u(n);
    w.u(b.index?.length ?? 0);
    w.floats(b.position, n * 3);
    if (b.normal) w.floats(b.normal, n * EACH.normal);
    if (b.uv) w.floats(b.uv, n * EACH.uv);
    if (b.color) w.floats(b.color, n * EACH.color);
    if (second) w.floats(second, n * EACH.uv);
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
}

/** One geometry by itself, as a scene has it. */
export function geometryWords(b: BufferGeometry3D): Uint32Array {
    const w = new Writer();
    writeBuffer(w, b);
    return w.result();
}

const NOTHING: BufferGeometry3D = { type: "buffer", position: [] };

function writeGeometry(w: Writer, g: Geometry3D, report: EncodeReport, lit = true): void {
    switch (g.type) {
        case "solid": {
            const plain = solidOf(g).plain();
            if (plain) writePlain(w, plain);
            else writeBuffer(w, NOTHING);
            return;
        }
        case "buffer":
            writeBuffer(w, g, lit);
            return;
        case "parametric":
            writeBuffer(w, evaluateParametric(g), lit);
            return;
        case "edges":
            w.u(EDGES); w.f(g.thresholdAngle);
            writeGeometry(w, g.source, report, false);
            return;
        case "wireframe":
            w.u(WIREFRAME);
            writeGeometry(w, g.source, report, false);
            return;
        default:
            report.unsupported.add(`geometry:${g.type}`);
            w.u(255);
    }
}

/** `g` with a surface in it worked out. */
function workedOut(g: Geometry3D): Geometry3D {
    if (g.type === "parametric") return evaluateParametric(g);
    if (g.type !== "edges" && g.type !== "wireframe") return g;
    const source = workedOut(g.source);
    return source === g.source ? g : { ...g, source };
}

/** The buffer `g` is, or lies over. */
function bufferIn(g: Geometry3D): BufferGeometry3D | null {
    if (g.type === "edges" || g.type === "wireframe") return bufferIn(g.source);
    return g.type === "buffer" ? g : null;
}

/** Whether what `kind` of thing is drawn takes light, so that its mesh needs normals. */
const takesLight = (kind: string) => kind !== "points" && kind !== "line" && kind !== "segments";

/** A geometry's structure without its data, as the reconciler's `geometrySignature`. */
function signature(g: Geometry3D): string {
    const bag = g as unknown as Record<string, unknown>;
    let out: string = g.type;
    for (const k of Object.keys(bag).sort()) {
        const v = bag[k];
        if (k === "type" || k === "revision" || k === "bounds" || v === undefined || typeof v === "function") continue;
        if (k === "source") out += `|source=${signature(v as Geometry3D)}`;
        else if (ArrayBuffer.isView(v) || (Array.isArray(v) && v.length > 3)) out += `|${k}#${(v as ArrayLike<number>).length}`;
        else out += `|${k}=${typeof v === "object" ? JSON.stringify(v) : String(v)}`;
    }
    return out;
}

interface Slot {
    id: number;
    revision: number | undefined;
    arrays: readonly unknown[];
    /** What was sent of it beside its vertices, once it has changed. */
    rest?: Rest | null;
    /** How often on end that was not the same. */
    misses?: number;
}

/** What a mesh is beside where its vertices are and face, as it was sent. */
interface Rest { uv?: Float32Array; color?: Float32Array; index?: Uint32Array; parts: string }

/** After this many changes of more than its vertices a mesh is looked at only now and then. */
const MISSES = 3, LOOKS = 16;

const restOf = (g: BufferGeometry3D): Rest => ({
    uv: g.uv && Float32Array.from(g.uv), color: g.color && Float32Array.from(g.color), index: g.index && Uint32Array.from(g.index), parts: JSON.stringify(g.parts),
});

function sameRest(g: BufferGeometry3D, rest: Rest): boolean {
    const same = (given: ArrayLike<number> | undefined, b: Float32Array | Uint32Array | undefined) => {
        if (!given || !b) return given === b;
        if (given.length !== b.length) return false;
        const a = given.constructor === b.constructor ? given : b instanceof Uint32Array ? Uint32Array.from(given) : Float32Array.from(given);
        for (let i = 0; i < b.length; i++) if (a[i] !== b[i]) return false;
        return true;
    };
    return JSON.stringify(g.parts) === rest.parts && same(g.index, rest.index) && same(g.uv, rest.uv) && same(g.color, rest.color);
}

const arraysOf = (g: BufferGeometry3D): readonly unknown[] => [g.position, g.normal, g.uv, g.color, g.index, g.parts];
const sameArrays = (a: readonly unknown[], b: readonly unknown[]) => a.every((of, i) => of === b[i]);

/** Whether arrays that are not the same hold the same. */
function holdTheSame(a: readonly unknown[], b: readonly unknown[]): boolean {
    return a.every((of, i) => {
        const [p, q] = [of, b[i]] as (ArrayLike<unknown> | undefined)[];
        if (p === q) return true;
        if (!p || !q || p.length !== q.length) return false;
        if (typeof p[0] === "object") return JSON.stringify(p) === JSON.stringify(q);
        for (let k = 0; k < p.length; k++) if (!Object.is(p[k], q[k])) return false;
        return true;
    });
}

/**
 * Geometry the renderer keeps across frames (stream v3). A geometry is sent
 * once as a def (id and geometry) and drawn by reference (geometry type 16).
 * An id's content never changes: new content takes a new id (of a mesh whose
 * vertices alone moved, with only those: type 19), and an id no
 * draw refers to in a frame is dropped, here and by the renderer, at that
 * frame. One table per renderer scene, beside its {@link TextureTable}.
 *
 * Fixed-shape geometry is keyed by its words. A buffer, which a parametric
 * surface is once worked out, is known by its arrays and `revision`, so
 * drawables that come and go around it never send it again. Arrays not seen
 * before are compared with the last ones of the same slot, keyed as the
 * reconciler keys a drawable (`<node>|<kind>|<signature>|<nth>`): a component
 * that builds the same mesh every frame sends it once too.
 */
export class GeometryTable {
    private next = 1;
    /** Those written out whole, by a hash of their words. */
    private byWords = new Map<number, { id: number; words: Uint32Array }[]>();
    private slots = new Map<string, Slot>();
    /** What is drawn of solids and models: themselves, and the lines over them. */
    private kept = new Map<BufferGeometry3D, Map<string, number>>();
    /** Buffers by their positions. */
    private buffers = new Map<unknown, Slot & { lit: boolean }>();
    private live = new Set<number>();
    /** The plain solids among them, for what the renderer says of one later. */
    readonly solids = new Map<number, Solid>();
    /** The node each def was first drawn by this frame. */
    private nodes = new Map<number, string>();
    private nth = new Map<string, number>();
    private defs = new Writer();
    /** The vertices that belong between the words of `defs`: many, so they are written once, at the end. */
    private moved: { at: number; b: BufferGeometry3D; n: number }[] = [];
    /** What the scenes that draw these are written with, one after another. */
    readonly words = new Writer();
    private count = 0;
    /** What is scattered, which the renderer keeps as it does these. */
    readonly scatters = new ScatterTable();
    /** The lists of copies, which it keeps too. */
    readonly copies = new CopyTable();

    /** How many defs the last frame sent. */
    get sent(): number { return this.count; }

    /** Starts a frame. */
    begin(): void {
        this.scatters.begin();
        this.copies.begin();
        this.live.clear();
        this.nodes.clear();
        this.nth.clear();
        this.defs.n = 0;
        this.moved.length = 0;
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
        this.copies.end();
        w.u(this.count);
        let from = 0;
        for (const { at, b, n } of this.moved) {
            w.append(this.defs, from, from = at);
            w.floats(b.position, n * 3);
            if (b.normal) w.floats(b.normal, n * EACH.normal);
        }
        this.moved.length = 0;
        w.append(this.defs, from);
        for (const [k, defs] of this.byWords) {
            if (defs.every((d) => this.live.has(d.id))) continue;
            const left = defs.filter((d) => this.live.has(d.id));
            if (left.length > 0) this.byWords.set(k, left);
            else this.byWords.delete(k);
        }
        for (const [k, s] of this.slots) if (!this.live.has(s.id)) this.slots.delete(k);
        for (const [k, s] of this.buffers) if (!this.live.has(s.id)) this.buffers.delete(k);
        for (const [k, ids] of this.kept) {
            for (const [as, id] of ids) if (!this.live.has(id)) ids.delete(as);
            if (ids.size === 0) this.kept.delete(k);
        }
        for (const id of this.solids.keys()) if (!this.live.has(id)) this.solids.delete(id);
    }

    /** The def id for `g`, drawn by an op of `kind` in node scope `scope`. */
    ref(given: Geometry3D, scope: string, kind: string, report: EncodeReport): number {
        const d = this.defs, g = workedOut(given), lit = takesLight(kind);
        if ("solid" in g) return this.model(g as SolidMesh);
        if ((g.type === "edges" || g.type === "wireframe") && "solid" in g.source) {
            return this.once(g.source as SolidMesh, g.type === "edges" ? `edges ${g.thresholdAngle}` : g.type, () => writeGeometry(d, g, report));
        }
        const buffer = bufferIn(g);
        if (!buffer) {
            const start = d.n;
            d.u(0);
            writeGeometry(d, g, report);
            const hash = d.hash(start + 1), alike = this.byWords.get(hash);
            const known = alike?.find((of) => d.holds(start + 1, of.words));
            if (known) {
                d.n = start;
                return this.use(known.id);
            }
            const words = d.slice(start + 1), id = this.add(start);
            if (alike) alike.push({ id, words });
            else this.byWords.set(hash, [{ id, words }]);
            if (g.type === "solid") this.solids.set(id, solidOf(g));
            return id;
        }
        const { revision } = buffer, arrays = arraysOf(buffer);
        const known = g === buffer ? this.buffers.get(buffer.position) : undefined;
        if (known && known.lit === lit && known.revision === revision && sameArrays(arrays, known.arrays)) return this.use(known.id);
        const base = `${scope}|${kind}|${signature(g)}`;
        const n = this.nth.get(base) ?? 0;
        this.nth.set(base, n + 1);
        const key = `${base}|${n}`;
        const slot = this.slots.get(key);
        const same = slot && slot.revision === revision && (sameArrays(arrays, slot.arrays) || (revision === undefined && holdTheSame(arrays, slot.arrays)));
        let id: number, { rest, misses = 0 } = slot ?? {};
        if (same) id = this.use(slot.id);
        else {
            const start = d.n, { skin, morphs } = buffer as ModelGeometry;
            d.u(0);
            if (g === buffer && rest && sameRest(buffer, rest)) {
                // The last frame's def, with these vertices.
                const n = Math.floor(buffer.position.length / 3);
                d.u(MOVED); d.u(slot!.id); d.u(n); d.u(buffer.normal ? 1 : 0);
                this.moved.push({ at: d.n, b: buffer, n });
                misses = 0;
            } else {
                writeGeometry(d, g, report, lit);
                // Still ones hold nothing.
                rest = slot && g === buffer && !skin && !morphs?.length && (misses < MISSES || misses % LOOKS === 0) ? restOf(buffer) : null;
                if (slot) misses++;
            }
            id = this.add(start);
        }
        this.slots.set(key, { id, revision, arrays, rest, misses });
        // Two meshes over the same points are told apart by their slots.
        if (g === buffer && (!known || !this.live.has(known.id))) this.buffers.set(buffer.position, { id, revision, arrays, lit });
        return id;
    }

    /** The def id for a mesh that never changes: a model file's, or a solid's. */
    model(g: BufferGeometry3D, kind = "mesh"): number {
        return this.once(g, "", () => writeBuffer(this.defs, g, takesLight(kind), true));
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
    const type = (l as { type?: string } | null)?.type ?? "";
    return Object.hasOwn(LIGHT, type) && (type !== "shader" || lightScripts3D(l).light !== undefined);
}

function writeLight(w: Writer, written: LightData3D, shaders: ShaderWriter, at: ShaderScope3D, report: EncodeReport): void {
    const l = fitLight3D(written);
    const all = wholeLight3D(l), parallel = isParallel3D(l);
    const num = (key: string) => Number(all[key] ?? 0);
    const strength = Math.max(num("intensity"), 0);
    const colour = (key: string) => {
        const value = all[key] as Color | undefined;
        const kelvin = l.type === "sky" ? undefined : (all.temperature as number | undefined);
        const rgb = value === undefined ? [0, 0, 0] : lightColor3D(typeof value === "string" ? parseColor(value) : value, kelvin);
        for (const v of rgb) w.f(v * strength);
    };
    w.u(parallel ? LIGHT.sun : LIGHT[l.type]);
    colour(l.type === "sky" ? "sky" : "color");
    colour("ground");
    w.v3(parallel ? sunPlace3D(num("orbit"), num("elevation")) : vec(all.position as VecIn));
    w.vec(all.target as VecIn);
    w.f(num("distance"));
    w.f(num("angle"));
    w.f(num("penumbra"));
    w.u(all.shadow ? 1 : 0);
    w.f(num("size"));
    w.f(num("width"));
    w.f(num("height"));
    const { light, shadow } = lightScripts3D(written);
    for (const script of [light, shadow]) {
        w.u(script ? 1 : 0);
        const p = script && shaders.shader("light", script, at);
        if (p && script === shadow && !castsWritten(p)) {
            report.issues?.push({ kind: "data", feature: "3d:light:shadow", message: "A light's `shadow` takes a script with a `fn shadow(in: ShadowIn) -> vec3f`, and this one has none: the shadow is as it is without.", ...(at.node && { nodeId: at.node }) });
        }
    }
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
    /** A pixel shows one place of the scene: none of its samples are mixed. */
    single?: boolean;
    /** How much of what the scene asks of rays is done. */
    rays?: RenderSurface["rays"];
    /** A model file, once it is loaded. */
    model?(src: string): ModelFile | null;
    /** Whether the picture at `src` is loaded. A material is drawn as if it hadn't one that isn't. */
    picture?(src: string): boolean;
    /** The gray values of a loaded picture, for a scatter to be masked with. */
    mask?(src: string): MaskPicture | null;
    /** The mesh of a solid. Null where there is none; why is the host's to say. */
    solid?(solid: Solid, node: string): SolidMesh | null;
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
        w.vec(p.position as VecIn);
        w.f(p.width);
        w.f(p.height);
        w.f(p.softness);
        w.color(p.color);
        w.f(p.intensity);
    }
}

const hasNoUvs = (g: Geometry3D) => g.type === "gpu" || (g.type === "buffer" && !g.uv);
const NO_PARTS: MaterialParts3D = {};

/** All there is to a material that has only numbers, words and switches, as a key; null of any other. */
function plainKey(material: Material3D): string | null {
    if (typeof material !== "object" || material === null) return null;
    let key = "";
    for (const name in material) {
        const value: unknown = (material as Record<string, unknown>)[name];
        if (typeof value === "string") key += `${name}="${value}"`;
        else if (typeof value === "number" || typeof value === "boolean") key += `${name}=${value} `;
        else if (value !== undefined) return null;
    }
    return key;
}

/** Pictures on a mesh with nothing that says where they lie. */
function missingUvs(g: Geometry3D, materials: readonly Material3D[], node: string, report: EncodeReport): void {
    if (!hasNoUvs(g)) return;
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


/** What a node's own drawing calls its parts, for what is drawn inside it and belongs to one. */
interface NodeScope {
    node: string;
    above: NodeScope | null;
    names: Set<string> | undefined;
    solid: boolean;
    /** Something of it is not there to ask yet. */
    unknown: boolean;
}

/** Geometry before solids were values, which a stored document may still hold. */
const SHAPES = new Set(["box", "sphere", "cylinder", "cone", "torus", "torusKnot", "capsule", "polyhedron", "plane", "circle", "ring", "lathe", "tube", "extrude"]);
const GEOMETRIES = new Set(["solid", "buffer", "parametric", "edges", "wireframe", "modelGeometry", "gpu"]);

function unknownGeometry(type: string, node: string): RenderIssue {
    const instead = SHAPES.has(type)
        ? `Write \`Solid.${type}(…)\` in code, or \`{ "type": "solid", "v": 1, "root": "a", "nodes": { "a": { "op": "${type}", … } } }\` in a document.`
        : "It can be a `Solid`, or one of those `Geo` makes.";
    return { kind: "data", feature: `3d:geometry:${type}`, lacks: "object", message: `Nothing is drawn for a geometry of type "${type}", as there is none. ${instead}`, ...(node && { nodeId: node }) };
}

const NO_NAMES: readonly string[] = [];

/**
 * Encodes a recorded scene. `report` collects what will not draw. With
 * `geometries`, geometry goes by reference to defs the renderer keeps (pass
 * the same table every frame of one renderer scene), and the words are good until the next
 * scene is encoded with it; without, inline.
 */
export function encodeScene3D(
    scene: Scene3D,
    report: EncodeReport = { unsupported: new Set() },
    textures?: TextureTable,
    geometries?: GeometryTable,
    programs?: { host: ProgramHost; table: ProgramTable },
    host?: SceneHost,
    motion?: Motion3D,
): Uint32Array {
    const w = geometries?.words ?? new Writer();
    w.n = 0;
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
    const glass: NonNullable<MaterialContext["glass"]> = { any: false }, lighting = scene.lightingDescriptor();
    const root: ShaderScope3D = { node: "", time: scene.elapsed ?? 0 };
    const at: ShaderScope3D[] = [root];
    const here = (): ShaderScope3D => at[at.length - 1];
    const ctx = (): MaterialContext => ({ shaders, at: here(), textures, lighting, root, report, glass, here: (t) => isHere(t, host) });
    // The node scopes the ops sit in (core puts the node id on a push's `key`).
    const scopes: string[] = [""];
    let within: NodeScope = { node: "", above: null, names: undefined, solid: false, unknown: false };
    const opened: NodeScope[] = [within];
    const abouts: { name: string; node: string; of: NodeScope | null }[] = [];
    const named = (g: Geometry3D, parts: object | undefined) => {
        if (parts && g !== NOTHING) unknownParts(g, parts, here().node, report);
        if (g === NOTHING) within.unknown = true;
        if ("solid" in g) within.solid = true;
        for (const name of partNames(g) ?? NO_NAMES) (within.names ??= new Set()).add(name);
    };
    const gpuArguments = (g: Geometry3D) => {
        if (g.type === "gpu") shaders.ref(g.indirect, here());
    };
    const loaded = (src: string): ModelFile | null => {
        const file = host?.model?.(src) ?? null;
        if (!file) report.unsupported.add("model-not-loaded");
        for (const what of file?.unread ?? []) report.unsupported.add(`model:${src}:${what}`);
        return file;
    };
    /** A geometry out of a model file, or one the modeler makes, as the buffers it is, wherever it sits. */
    const resolved = (g: Geometry3D): Geometry3D => {
        if (g.type === "edges" || g.type === "wireframe") {
            const source = resolved(g.source);
            return source === g.source ? g : { ...g, source };
        }
        if (g.type === "solid") {
            const solid = solidOf(g);
            if (solid.plain()) return g;
            if (!host?.solid) report.unsupported.add("solid");
            return host?.solid?.(solid, here().node) ?? NOTHING;
        }
        if (!GEOMETRIES.has(g.type)) {
            (report.issues ??= []).push(unknownGeometry(String((g as { type: unknown }).type), here().node));
            return NOTHING;
        }
        if (g.type === "buffer") {
            const short = shortOf(g);
            if (short.length === 0) return g;
            const n = Math.floor(g.position.length / 3), { node } = here();
            for (const k of short) {
                const feature = `3d:buffer:${k}`;
                if (report.issues?.some((said) => said.feature === feature && (said.nodeId ?? "") === node)) continue;
                (report.issues ??= []).push({ kind: "data", feature, message: `This mesh is drawn without its \`${k}\`: it has ${n} vertices and \`${k}\` ${g[k]!.length} numbers, not ${EACH[k]} for each.`, ...(node && { nodeId: node }) });
            }
            return { ...g, ...Object.fromEntries(short.map((k) => [k, undefined])) };
        }
        if (g.type !== "modelGeometry") return g;
        const file = loaded(g.src);
        return (file && modelGeometry(file, g.node)) ?? NOTHING;
    };
    /** Whether any of a mesh's materials lies on its edges or in its creases. */
    const liesOnFolds = (material: Material3D, parts: MaterialParts3D = {}): boolean => [material, ...Object.values(parts).map((part) => partMaterial3D(material, part))].some((m) => !m?.wireframe && onFolds3D(m));
    const geometry = (given: Geometry3D, kind: string, folds = false): Geometry3D => {
        const g = resolved(given);
        if (folds && g.type === "gpu") materialIssue(report, here().node, "layers", "The triangles of a mesh that a GPU program makes can't be looked at, so nothing lies on its `\"edges\"` and `\"creases\"`: use another `where` for the layer.");
        if (g.type === "gpu") {
            w.u(GPU);
            shaders.ref(g.vertices, here());
            shaders.ref(g.indices, here());
            w.u(g.count ?? 0);
            w.u(g.bounds ? 1 : 0);
            if (g.bounds) { w.vec(g.bounds.min); w.vec(g.bounds.max); }
        } else if (geometries) {
            w.u(REF);
            w.u(geometries.drawn(geometries.ref(g, scopes[scopes.length - 1], kind, report), here().node));
        } else writeGeometry(w, g, report, takesLight(kind));
        return g;
    };
    const ratio = host?.pixelRatio ?? 1;
    const writeLine = ({ mode, joined, shape }: Extract<Scene3DOp, { kind: "line" }>) => {
        const metres = shape.weightUnit === "m";
        w.u(mode === "segments" ? (joined ? 3 : 1) : mode === "loop" ? 2 : 0);
        w.u(metres ? 1 : 0);
        w.f(metres ? shape.weight : shape.weight * ratio);
        for (const cap of [shape.cap, shape.startCap, shape.endCap]) w.u(cap === "round" ? 1 : cap === "square" ? 2 : 0);
        w.u(shape.join === "round" ? 1 : shape.join === "bevel" ? 2 : 0);
        w.f(shape.miterLimit);
        w.f(shape.dashOffset);
        w.u(shape.dash.length);
        w.floats(shape.dash);
    };
    let opAt = 0;
    const drawnWith = (materials: DrawnMaterials["materials"]) => report.drawn?.set(opAt, { node: here().node, materials });
    /** The words of this frame's plain materials: of many meshes few differ in what they are made of. */
    const plain = new Map<string, Uint32Array>();
    /** What a mesh of `g` is made of, and each part of it that is something else. */
    const surface = (g: Geometry3D, material: Material3D, parts: MaterialParts3D = NO_PARTS) => {
        const key = plainKey(material), known = key === null ? undefined : plain.get(key);
        if (known) w.words(known);
        else {
            const from = w.n, said = report.issues?.length ?? 0;
            writeMaterial(w, material, ctx());
            // What is wrong with it is said of each that has it.
            if (key !== null && (report.issues?.length ?? 0) === said) plain.set(key, w.slice(from));
        }
        if (parts === NO_PARTS) {
            if (report.drawn) drawnWith([{ material }]);
            if (hasNoUvs(g)) missingUvs(g, [material], here().node, report);
            w.u(0);
            return;
        }
        const list = Object.entries(parts);
        drawnWith([{ material }, ...list.map(([part, own]) => ({ part, material: partMaterial3D(material, own) }))]);
        missingUvs(g, [material, ...list.map(([, part]) => partMaterial3D(material, part))], here().node, report);
        w.u(list.length);
        for (const [name, part] of list) {
            writeText(w, name);
            writeMaterial(w, partMaterial3D(material, part), ctx(), { name, mesh: material });
        }
    };
    const misfit = (of: { misfits?: Readonly<Record<string, unknown>>; strays?: Readonly<Record<string, string>> }) => {
        if (!of.misfits && !of.strays) return;
        const { misfits: parts = {}, strays = {} } = of;
        for (const [name, message] of Object.entries(strays)) materialIssue(report, here().node, name, `${message} It is left out.`);
        for (const [name, given] of Object.entries(parts)) {
            const instead = typeof given === "string" ? ` Write \`{ fill: ${JSON.stringify(given)} }\` for a colour.` : given === false ? " Leave it `undefined` where there is none." : "";
            materialIssue(report, here().node, `parts.${name}`, `\`parts.${name}\` is ${JSON.stringify(given)}, which is no material, and is left out.${instead}`);
        }
    };
    // One that core recorded is settled already; this is for one made by hand.
    const meshes = hostMeshes((solid) => host?.solid?.(solid, "") ?? null, (src) => host?.model?.(src) ?? null);
    scene._settle(meshes);
    if (scene.issues.length > 0) (report.issues ??= []).push(...scene.issues);
    w.u(MAGIC);
    w.u(VERSION);
    w.f(host?.pixelRatio ?? 1);

    const tone = scene.toneSettings(), curve = toneOf(tone?.mapping);
    w.u(curve === null ? NO_TONE : TONE[curve?.type ?? "neutral"]);
    if (curve?.type === "shader") shaders.shader("tone", curve, root);
    w.f(2 ** (tone?.exposure ?? 0));
    const shadows = scene.shadowSettings() || null;
    w.u(shadows ? 1 : 0);
    w.u(shadows?.quality === "low" ? 0 : shadows?.quality === "high" ? 2 : 1);
    const fog = scene.fogDescriptor();
    const air = fog?.type === "volume" ? fog : null, thick = fog?.type === "thick" ? fog : null, distance = fog?.type === "distance" ? fog : null;
    w.u(thick ? 2 : distance ? 1 : 0);
    w.color((distance ?? thick)?.color);
    const unsaid = fogLengths3D(looksAt(scene.cameraDescriptor()) ?? 5);
    w.f(distance?.near ?? unsaid.near);
    w.f(distance?.far ?? unsaid.far);
    w.f(thick ? thick.density ?? unsaid.density : undefined);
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
        w.vec(of.rotation as VecIn);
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
    // Told below, once what is scattered at rest can be asked for.
    const level = w.n, rest = ground === "auto" && (shadows || indirect) ? scene.atRest() : null;
    if (ground !== null) {
        w.f(ground !== "auto" ? ground : undefined);
    }
    // A preview's: 0 for as many rays as the scene asks for, 1 for fewer of them, and `null` for none.
    const fewer = host?.rays === "light" ? null : host?.rays === "balanced" ? 1 : 0;
    if (fewer === null && (indirect?.rays || scene.postEffects().some((p) => p.type === "ssr" && p.rays))) {
        report.issues?.push({ kind: "missing", feature: "3d:rays", message: "This is a light preview: bounced light and reflections are found without rays, so an export is another picture" });
    }
    // v17: indirect light. v19: its reach, and how much of the renderer's own comes on top. 2: found by rays. 3 (v41): by fewer.
    w.u(!indirect ? 0 : indirect.rays && fewer !== null ? 2 + fewer : 1);
    if (indirect) {
        const { reach, ownReach = reach === undefined ? 1 : 0, strength, bounce } = indirect;
        for (const v of [reach ?? 0, ownReach, strength, bounce]) w.f(v);
    }
    // v5: volumetric fog, post.
    w.u(air ? 1 : 0);
    if (air) {
        shaders.shader("air", air, root);
        w.u(air.steps ?? 48);
        w.f(air.reach);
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
        else if (p.type === "outline") {
            // v44: its kinds of line, a weight of 0 for one it doesn't draw.
            w.u(4);
            for (const line of [p.edge ?? (p.crease ? null : {}), p.crease]) {
                w.color(line?.color ?? p.color);
                w.f(line ? (line.weight ?? p.weight ?? 2) * (host?.pixelRatio ?? 1) : 0);
            }
        }
        else if (p.type === "ssr") { w.u(p.rays && fewer !== null ? 6 + fewer : 5); w.f(p.strength); w.f(p.reach); w.f(p.thickness); }
    }

    // v28: motion blur.
    const moves = motion && new Moves(motion);
    w.u(moves ? 1 : 0);
    if (moves) {
        w.floats(moves.blur);
        w.u(motion.ghosts === undefined ? 0 : motion.ghosts + 1);
    }

    const keys: string[] = [];
    const ops = scene.ops().filter((op) => {
        if (op.kind === "push") keys.push(op.transform?.key ?? keys.at(-1) ?? "");
        else if (op.kind === "pop") keys.pop();
        return op.kind !== "light" || lit(op.light, keys.at(-1) ?? "", report);
    });
    // Where the scopes stand, only for scenes that ask.
    const scattering = ops.some((op) => op.kind === "scatter");
    const stood = new Scopes();
    const drew = (of: Drawn["of"], t: Transform3D | undefined) => { if (scattering) stood.drew(of, t); };
    const reading: Reading = {
        mesh: (g) => {
            const made = g.type === "solid" ? host?.solid?.(solidOf(g), here().node) ?? null : resolved(g);
            if (!made && !host?.solid) report.unsupported.add("solid");
            return made === NOTHING ? null : meshIn(made);
        },
        model: loaded,
        picture: (mask) => (!("picture" in mask) ? null : typeof mask.picture === "string" ? host?.mask?.(mask.picture) ?? null : rowsPicture(mask.picture)),
    };
    const scatters = geometries?.scatters ?? new ScatterTable();
    /** The same, with what is in `of` for a mask to be near to. */
    const readingIn = (of: Scene3D, slots: string): Reading => {
        let nearby: Nearby | undefined;
        const read: Reading = {
            ...reading,
            near: (mask, op, world, say) => {
                nearby ??= new Nearby(of.ops(), {
                    mesh: reading.mesh, model: reading.model, elsewhen: (id) => of.lastWith(id) !== null,
                    stand: (other, at, around, slot) => stand(scatters, `${slots}${slot}`, other, at, around, read, () => { }),
                });
                return nearby.placed(op, () => nearby!.to(mask, op, world, say));
            },
        };
        return read;
    };
    if (ground === "auto" && rest) {
        // What there is to say of a geometry is said where it is drawn, with its node.
        const said = report.issues?.length ?? 0;
        const there = (g: Geometry3D) => { const found = resolved(g); return found === NOTHING ? null : found; };
        const atRest = readingIn(rest, "rest|");
        const lowest = lowestAtRest(rest, { geometry: there, model: (src) => host?.model?.(src) ?? null, scatter: (op, parent, around, n) => stand(scatters, `rest|${n}`, op, parent, around, atRest, () => { }) });
        if (report.issues) report.issues.length = said;
        w.setF(level, Math.min(lowest ?? 0, 0));
    }
    const now = readingIn(scene, "");
    /** Copies over a surface: how many draws it took. */
    const scatter = (op: ScatterOp3D): number => {
        const { node, time } = here(), slot = `${scopes[scopes.length - 1]}|${nthScatter++}`;
        const stands = stand(scatters, slot, op, stood.world, () => stood.around(), now, (what, message, kind = "data") => {
            const feature = `3d:scatter:${what}`;
            if (!report.issues?.some((said) => said.feature === feature && said.message === message && (said.nodeId ?? "") === node)) (report.issues ??= []).push({ kind, feature, message, ...(node && { nodeId: node }) });
        });
        if (!stands) return 0;
        const { plan, things, feet, sets, frame } = stands;
        let draws = 0, brought: KeptCopies | null = null;
        things.forEach(({ meshes }, i) => {
            const set = sets[i], foot = feet[i];
            if (!set || set.count === 0) return;
            const height = foot.max[1] - foot.min[1], long = Math.max(height, foot.max[0] - foot.min[0], foot.max[2] - foot.min[2]);
            const { wind } = plan, { fresh } = set;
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
                    // For grass, 1 and how wide a blade is at its foot, of the tuft's height.
                    w.f(given && bladeFoot3D(given) > 0 && bladeFoot3D(lod.mesh) > 0 ? 1 + foot.fine * bladeFoot3D(lod.mesh) / height : foot.fine < height * 0.25 ? 1 : 0);
                    w.f(plan.grow);
                    for (const v of [wind.direction, wind.strength, wind.speed, wind.gust, time]) w.f(v);
                    const brings = fresh && brought !== set;
                    w.u(brings ? 1 : 0);
                    if (brings) {
                        brought = set;
                        w.floats(set.min);
                        w.floats(set.max);
                        w.u(set.count);
                        w.floats(set.data);
                        w.u(set.cells.length);
                        for (const c of set.cells) {
                            w.u(c.first);
                            w.u(c.count);
                            w.floats(c.min);
                            w.floats(c.max);
                        }
                    }
                    w.v3({ x: set.size, y: set.size, z: set.size });
                    const drawn = geometry(lod.mesh, `scatter${k}`);
                    surface(drawn, material, parts);
                    if (k === 0 && parts) unknownParts(drawn, parts, node, report);
                    writeTransform(w, { ...(frame && posed(frame)), visible: op.transform?.visible, shadow: op.transform?.shadow, renderOrder: op.transform?.renderOrder }, report);
                    draws++;
                    opAt++;
                });
            }
        });
        scatters.sent(slot);
        // Its strays are told with what else is wrong with the scatter.
        op.things.forEach(({ misfits }) => misfit({ misfits }));
        return draws;
    };
    let nthScatter = 0, nthCopies = 0;
    const counted = w.n;
    let count = ops.length;
    w.u(count);
    /** How many draws each scatter took. */
    const scattered: number[] = [];
    const lights: { light: LightData3D; node: string }[] = [];
    for (const op of ops) {
        switch (op.kind) {
            case "push": {
                const key = (op.transform as { key?: unknown } | undefined)?.key;
                scopes.push(key === undefined ? `${scopes[scopes.length - 1]}/${scopes.length}` : String(key));
                at.push({ node: key === undefined ? "" : String(key), time: (op.transform as { time?: number } | undefined)?.time ?? at[at.length - 1].time });
                if (key !== undefined) within = { node: String(key), above: within, names: undefined, solid: false, unknown: false };
                opened.push(within);
                if (scattering) stood.push(op.transform);
                w.u(1); writeTransform(w, op.transform, report, moves?.push(op.transform));
                break;
            }
            case "pop":
                moves?.pop();
                if (scopes.length > 1) { scopes.pop(); at.pop(); opened.pop(); stood.pop(); within = opened[opened.length - 1]; }
                w.u(2);
                break;
            case "light":
                w.u(3); writeLight(w, op.light, shaders, ctx().at, report);
                lights.push({ light: fitLight3D(op.light), node: ctx().at.node });
                break;
            case "camera": {
                w.u(4); w.f(op.shot ?? 0); writeCamera(w, op.camera, here().node, report);
                if (!moves) break;
                const was = moves.camera();
                w.u(was ? 1 : 0);
                // What is wrong with it was said of that frame.
                if (was) writeCamera(w, was, "", { unsupported: new Set() });
                break;
            }
            case "mesh": {
                w.u(5);
                const g = geometry(op.geometry, op.kind, liesOnFolds(op.material, op.parts));
                surface(g, op.material, op.parts);
                misfit(op);
                if (op.about === undefined) { named(g, op.parts); drew(op.geometry, op.transform); }
                else abouts.push({ name: op.about, node: here().node, of: within.above });
                gpuArguments(op.geometry);
                writeTransform(w, op.transform, report, moves?.op(op));
                break;
            }
            case "instances": {
                w.u(6);
                const g = geometry(op.geometry, op.kind, liesOnFolds(op.material, op.parts));
                surface(g, op.material, op.parts);
                misfit(op);
                named(g, op.parts);
                gpuArguments(op.geometry);
                writeTransform(w, op.transform, report, moves?.op(op));
                const list = () => {
                    writePlaces(w, op.instances, report);
                    const colors = op.colors ?? [];
                    w.u(colors.length);
                    for (const c of colors) {
                        const [r, g, b, a] = typeof c === "string" ? parseColor(c) : (c as readonly number[]);
                        w.f(r); w.f(g); w.f(b); w.f(a ?? 1);
                    }
                };
                // Id 0 is a list for this frame alone.
                if (geometries) geometries.copies.write(w, `${scopes[scopes.length - 1]}|${nthCopies++}`, op, report, list);
                else { w.u(0); w.u(1); list(); }
                break;
            }
            case "points":
                w.u(7); geometry(op.geometry, op.kind); writeMaterial(w, op.material, ctx());
                misfit(op);
                gpuArguments(op.geometry);
                writeTransform(w, op.transform, report, moves?.op(op));
                break;
            case "line":
                drawnWith([{ material: op.material }]);
                w.u(8); geometry(op.geometry, op.kind); writeMaterial(w, op.material, ctx());
                misfit(op);
                if (op.geometry.type === "gpu" && (op.shape.weightUnit === "m" || op.shape.weight !== 1)) materialIssue(report, here().node, "stroke.weight", "The lines a GPU program makes are one pixel wide, whatever their `stroke`.");
                writeLine(op);
                gpuArguments(op.geometry);
                writeTransform(w, op.transform, report, moves?.op(op));
                break;
            case "sprite":
                drawnWith([{ material: op.material }]);
                misfit(op);
                w.u(9); writeMaterial(w, op.material, ctx()); writeTransform(w, op.transform, report, moves?.op(op));
                break;
            case "particles":
                w.u(11);
                misfit(op);
                geometry(op.geometry, op.kind);
                writeMaterial(w, op.material, ctx());
                w.u(op.count);
                w.u(op.sort === "depth" ? 1 : 0);
                w.f(op.soft);
                shaders.ref(op.from, here());
                shaders.ref(op.indirect, here());
                writeTransform(w, op.transform, report, moves?.op(op));
                break;
            case "volume":
                w.u(12);
                misfit(op);
                w.f(op.width); w.f(op.height); w.f(op.depth);
                writeMaterial(w, op.material, ctx());
                writeTransform(w, op.transform, report, moves?.op(op));
                break;
            case "scatter": {
                moves?.op(op);
                const draws = scatter(op);
                scattered.push(draws);
                count += draws - 1;
                break;
            }
            case "model": {
                w.u(10); writeTransform(w, op.transform, report, moves?.op(op));
                drew(op, op.transform);
                misfit(op);
                const file = loaded(op.src);
                if (!file && /\.obj(?:$|[?#])/i.test(op.src)) report.issues?.push({ kind: "data", feature: "3d:model:obj", lacks: "object", message: `"${op.src}" is an OBJ file, and only glTF models load, as .glb or .gltf: convert it.`, ...(here().node && { nodeId: here().node }) });
                const parts = file ? poseModel(file, op.animation, op.parts) : [];
                drawnWith(parts.map((p) => ({ part: p.own, material: p.material })));
                w.u(parts.length);
                for (const p of parts) {
                    const { geometry: g, kind } = p.primitive;
                    w.u(kind === "points" ? 1 : kind === "segments" ? 2 : 0);
                    if (kind === "segments") w.f(ratio);
                    if (geometries) { w.u(REF); w.u(geometries.drawn(geometries.model(g, kind), here().node)); }
                    else writeBuffer(w, g, takesLight(kind));
                    if (kind === "mesh") missingUvs(g, [p.material], here().node, report);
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
        if (op.kind !== "scatter") opAt++;
    }
    w.set(counted, count);
    for (const { name, node, of } of abouts) {
        if (of?.unknown || of?.names?.has(name)) continue;
        const message = `\`part\` is "${name}", but nothing the node around it draws is called that. ${namesHave(name, [...(of?.names ?? [])], of?.solid ?? false)}`;
        report.issues?.push({ kind: "missing", feature: `part:${name}`, message, ...(node && { nodeId: node }) });
    }
    if (geometries) geometries.end(w);
    else w.u(0);
    const some = lights.flatMap(({ light: { only }, node }, nth) => (only ? [{ only, node, nth }] : []));
    w.u(some.length);
    for (const { only, node, nth } of some) {
        const { draws, missing } = drawsIn(ops, only, scattered);
        for (const name of missing) (report.issues ??= []).push({ kind: "missing", feature: `3d:light:only:${name}`, message: `A light is \`only\` for "${name}", but no node of the scene has that \`key\` or \`id\`.`, ...(node && { nodeId: node }) });
        w.u(nth);
        w.u(draws.length);
        w.words(draws);
    }
    const chosen = post.flatMap((p, nth) => (p.type === "outline" && p.only ? [{ only: p.only, nth }] : []));
    w.u(chosen.length);
    for (const { only, nth } of chosen) {
        const { draws, missing } = drawsIn(ops, only, scattered);
        for (const name of missing) (report.issues ??= []).push({ kind: "missing", feature: `3d:post:only:${name}`, message: `An outline is \`only\` of "${name}", but no node of the scene has that \`key\` or \`id\`.` });
        w.u(nth);
        w.u(draws.length);
        w.words(draws);
    }
    shaders.programs(programs ? scene.sims() : [], { meshes, surfacesOf: (node, program) => surfacesOf3D(scene, node, program) }, (pass, by) => {
        w.u(pass.only ? 1 : 0);
        if (pass.only) {
            const { draws, missing } = drawsIn(ops, pass.only, scattered);
            for (const name of missing) (report.issues ??= []).push({ kind: "missing", feature: `gpu:scene:${name}`, message: `\`Gpu.scene\` draws only "${name}" into \`${pass.into}\`, but no node of the scene has that \`key\` or \`id\`.`, ...(by.node && { nodeId: by.node }) });
            w.u(draws.length);
            w.words(draws);
        }
        w.u(pass.material ? 1 : 0);
        if (pass.material) writeMaterial(w, pass.material, { ...ctx(), at: by });
    });
    const asked = programs?.table.surfaces.end() ?? [];
    w.u(asked.length);
    for (const { id, words } of asked) {
        w.u(id);
        w.u(words.length);
        w.words(words);
    }
    const gone = textures?.end() ?? [];
    w.u(gone.length);
    w.words(gone);
    w.u(host?.single ? 1 : 0);
    const { under } = scene;
    if (under) {
        if (under.color !== undefined) {
            const [r, g, b, a = 1] = typeof under.color === "string" ? parseColor(under.color) : under.color;
            w.color([r, g, b, a * under.opacity]);
        }
        else if (glass.tinted !== undefined && !env?.background) {
            materialIssue(report, glass.tinted, "glass.tint", "Glass colours what the scene has behind it, and a canvas's `fill` where that is a plain colour. This `fill` is a picture or a pattern: where only that is behind, it shows darker and without the glass's colour. Put it into the scene, on a wide `plane3d` far back, or as the environment's background.");
        }
    }
    return w.view();
}
