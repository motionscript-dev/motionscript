// Geometries as words, and the table that sends each once: what a scene draws again is named by its number.

import { evaluateParametric, solidOf, type BufferGeometry3D, type Geometry3D, type Solid } from "@motionscript/core";
import { CopyTable } from "./copies";
import type { ModelGeometry } from "./gltf";
import { ScatterTable } from "./scattered";
import { writeParts, writePlain, type SolidMesh } from "./solids";
import { type EncodeReport, Writer } from "./writer";

/** The kinds of geometry that have no number of their own in `solids.ts`. */
export const BUFFER = 9, EDGES = 14, WIREFRAME = 15, REF = 16, GPU = 17, MOVED = 19;

/** How many numbers of each array there are for a vertex. */
export const EACH = { normal: 3, uv: 2, color: 3 } as const;

/** The arrays of `b` that don't reach its last vertex. */
export function shortOf(b: BufferGeometry3D): (keyof typeof EACH)[] {
    const n = Math.floor(b.position.length / 3);
    return (Object.keys(EACH) as (keyof typeof EACH)[]).filter((k) => b[k] && b[k].length < n * EACH[k]);
}

/** `lit`: its normals are worked out where it has none. `stays`: it is of a kind that never changes, a model file's or a solid's. */
export function writeBuffer(w: Writer, b: BufferGeometry3D, lit = true, stays = false): void {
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

export const NOTHING: BufferGeometry3D = { type: "buffer", position: [] };

export function writeGeometry(w: Writer, g: Geometry3D, report: EncodeReport, lit = true): void {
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
export const takesLight = (kind: string) => kind !== "points" && kind !== "line" && kind !== "segments";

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
    /** Plain shapes by what was drawn, of this frame and the last: one recorded once is written out once. */
    private shapes = new Map<Geometry3D, number>();
    private before = new Map<Geometry3D, number>();
    /** How many were found there this frame, and how many more frames go without it. */
    private found = 0;
    private rests = 0;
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
    /** What belongs between the words of `defs`, of about `size` words: many, so they are written once, at the end. */
    private later: { at: number; size: number; write: (w: Writer) => void }[] = [];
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
        this.later.length = 0;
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
        w.room(this.later.reduce((size, l) => size + l.size, this.defs.n));
        let from = 0;
        for (const { at, write } of this.later) {
            w.append(this.defs, from, from = at);
            write(w);
        }
        this.later.length = 0;
        w.append(this.defs, from);
        for (const [k, defs] of this.byWords) {
            if (defs.every((d) => this.live.has(d.id))) continue;
            const left = defs.filter((d) => this.live.has(d.id));
            if (left.length > 0) this.byWords.set(k, left);
            else this.byWords.delete(k);
        }
        // Shapes recorded anew each frame are never found again, and to hold on to them makes them slow to clear away.
        if (this.rests > 0) this.rests--;
        else if (this.before.size > 0 && this.found < this.shapes.size) this.rests = LOOKS;
        [this.before, this.shapes] = [this.rests > 0 ? new Map() : this.shapes, new Map()];
        this.found = 0;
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
        const shape = given.type === "solid" ? this.shapes.get(given) ?? this.before.get(given) : undefined;
        if (shape !== undefined) {
            this.found++;
            this.shapes.set(given, shape);
            return this.use(shape);
        }
        const d = this.defs, g = workedOut(given), lit = takesLight(kind);
        if ("solid" in g) return this.model(g as SolidMesh);
        if ((g.type === "edges" || g.type === "wireframe") && "solid" in g.source) {
            return this.once(g.source as SolidMesh, g.type === "edges" ? `edges ${g.thresholdAngle}` : g.type, () => writeGeometry(d, g, report));
        }
        const buffer = bufferIn(g);
        if (!buffer) {
            const start = d.n, said = report.issues?.length ?? 0;
            d.u(0);
            writeGeometry(d, g, report);
            const same = this.rests === 0 && g.type === "solid" && (report.issues?.length ?? 0) === said;
            const hash = d.hash(start + 1), alike = this.byWords.get(hash);
            const known = alike?.find((of) => d.holds(start + 1, of.words));
            if (known) {
                d.n = start;
                if (same) this.shapes.set(given, known.id);
                return this.use(known.id);
            }
            const words = d.slice(start + 1), id = this.add(start);
            if (alike) alike.push({ id, words });
            else this.byWords.set(hash, [{ id, words }]);
            if (g.type === "solid") this.solids.set(id, solidOf(g));
            if (same) this.shapes.set(given, id);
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
                this.later.push({ at: d.n, size: n * 6, write: (w) => {
                    w.floats(buffer.position, n * 3);
                    if (buffer.normal) w.floats(buffer.normal, n * EACH.normal);
                } });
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
        return this.once(g, "", () => {
            const size = [g.position, g.normal, g.uv, g.color, g.index].reduce((all, a) => all + (a?.length ?? 0), 0);
            this.later.push({ at: this.defs.n, size, write: (w) => writeBuffer(w, g, takesLight(kind), true) });
        });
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
