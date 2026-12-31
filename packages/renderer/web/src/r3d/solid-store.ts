// The meshes of solids, made once per recipe and kept for the page, and what is told about them.

import { coarseForms, type RenderIssue, type Solid, solidTextOf } from "@motionscript/core";
import { polyline, type TextOutlines } from "../svg/text-outlines";
import type { TextSpec } from "../doc";
import { type BuildSolid, loadModeler, type MadeSolid, madeSolid, type StepNote } from "./modeler";
import { mendedSolid } from "./solid-mend";
import { AheadOfTime } from "./solid-worker";
import type { SolidMesh } from "./solids";

/** Finished meshes by recipe, the least recently drawn let go first. One that is still drawn somewhere is found again. */
export class SolidCache {
    private kept = new Map<string, { made: MadeSolid; bytes: number }>();
    private gone = new Map<string, WeakRef<SolidMesh>>();
    private held = 0;

    constructor(private readonly most: number) {}

    get bytes(): number {
        return this.held;
    }

    get size(): number {
        return this.kept.size;
    }

    has(key: string): boolean {
        return this.kept.has(key);
    }

    get(key: string): MadeSolid | null {
        const k = this.kept.get(key);
        if (k) {
            this.kept.delete(key);
            this.kept.set(key, k);
            return k.made;
        }
        const mesh = this.gone.get(key)?.deref();
        if (!mesh) return null;
        const made: MadeSolid = { mesh, issues: [], notes: [] };
        this.put(key, made);
        return made;
    }

    put(key: string, made: MadeSolid): void {
        this.gone.delete(key);
        const before = this.kept.get(key);
        if (before) this.held -= before.bytes;
        const bytes = key.length * 2 + 500 + (made.mesh ? sizeOf(made.mesh) : 0);
        this.kept.delete(key);
        this.kept.set(key, { made, bytes });
        this.held += bytes;
        for (const [k, of] of this.kept) {
            if (this.held <= this.most || k === key) break;
            this.kept.delete(k);
            this.held -= of.bytes;
            // Notes are told once more when it is built again, so only what has none is found this way.
            if (of.made.mesh && of.made.notes.length === 0 && !of.made.lacks?.length) this.gone.set(k, new WeakRef(of.made.mesh));
        }
        if (this.gone.size > 256) for (const [k, ref] of this.gone) if (!ref.deref()) this.gone.delete(k);
    }
}

const sizeOf = (m: SolidMesh) => [m.position, m.normal, m.uv, m.index].reduce((n, a) => n + ((a as Float32Array | undefined)?.byteLength ?? 0), 0);

/** Bytes of meshes kept for the page. */
const MOST = 256 << 20;
const cache = new SolidCache(MOST);
const ahead = new AheadOfTime(async () => (await loadModeler()).module, (key) => cache.has(key), (key, raw, ms) => {
    // The frame that draws it may have been first, and its mesh is on the GPU.
    if (cache.has(key)) return;
    const made = madeSolid(key, raw);
    cache.put(key, { ...made, ms, ...(!made.mesh && { unmended: true }) });
});

/** Letters as closed lines, none crossing another, by the host's shaper. */
export interface LetterShaper {
    textOutlines(spec: TextSpec): TextOutlines | null;
    /** The non-zero union of closed lines (paths.rs `merged_rings`). */
    mergeRings(points: Float32Array, counts: Uint32Array): ArrayLike<number>;
    /** Changes when a font arrives. */
    fonts(): number;
    /** Whether a font of that family is here. */
    has(family: string): boolean;
}

export interface SolidHost {
    letters(): LetterShaper | null;
    /** Playback, which says when it can't keep up; an export takes the time it takes. */
    playing(): boolean;
    /** A preview, which may show what an edit changes a moment later. What is awaited or exported may not. */
    live?(): boolean;
    /** A host's own modeler; without one it is the WASM file. */
    build?: BuildSolid;
    /** Where solids are built away from the page; without one it is the page's, for the WASM file. */
    ahead?: Pick<AheadOfTime, "ask" | "want">;
    now?(): number;
}

/** A solid that is drawn again and again with another recipe. */
interface Moving {
    solid: Solid;
    /** What was drawn last, by its key in the cache. */
    shown: string;
    /** What the worker was asked for since. */
    asked: string | null;
    /** Frames in a row that built it anew, and what they took. */
    builds: number;
    ms: number;
    still: number;
    /** What its author is told, once found. */
    slow: RenderIssue | null;
}

/** Builds longer than this, one after the other, are seen in playback. */
const SLOW_MS = 16;
const SLOW_BUILDS = 5;
/** Frames with one recipe after which a tween is over. */
const STILL = 60;
/** What changes in every frame of playback is a tween, and an older mesh would lag behind it. */
const EDITED = 3;
/** Drawn places watched at once. */
const WATCHED = 4096;

/** One storage adapter's solids: what its scenes draw, out of the page's meshes. */
export class SolidStore {
    private build: BuildSolid | null;
    private readonly ahead: SolidHost["ahead"] | null;
    private failed = false;
    private moving = new Map<string, Moving>();
    private nth = new Map<string, number>();
    private shaped = new Map<string, unknown[]>();
    private shapedWith = -1;
    /** What the last frame showed an older mesh for. */
    private waiting = new Set<Promise<void>>();

    constructor(private readonly host: SolidHost) {
        this.build = host.build ?? null;
        this.ahead = host.ahead ?? (host.build ? null : ahead);
    }

    /** Has the modeler here; rejects with why not. */
    async load(): Promise<void> {
        if (this.build) return;
        try {
            this.build = (await loadModeler()).build;
            this.failed = false;
            ahead.again();
        } catch (e) {
            this.failed = true;
            throw e;
        }
    }

    /** A solid some later frame draws, at `slot`. */
    prepare(solid: Solid, slot = ""): void {
        if (solid.texts.length === 0) this.ahead?.ask(solid.key, slot);
    }

    /** A frame begins. */
    begin(): void {
        this.nth.clear();
        this.waiting.clear();
    }

    playing(): boolean {
        return this.host.playing();
    }

    /** Settles once all is built that the last frame showed an older mesh for; null if there was none. */
    pending(): Promise<void> | null {
        return this.waiting.size === 0 ? null : Promise.all(this.waiting).then(() => {});
    }

    /** Its mesh, whatever that takes; in a preview, the one drawn there before while an edited one takes long. What is to
     *  be said about it goes to `issues`. */
    mesh(solid: Solid, node: string, issues: RenderIssue[]): SolidMesh | null {
        const n = this.nth.get(node) ?? 0;
        this.nth.set(node, n + 1);
        const tell = (issue: RenderIssue) => issues.push(node ? { ...issue, nodeId: node } : issue);
        if (!this.build) {
            // The loader said why.
            if (!this.failed) tell({ kind: "missing", feature: "3d:modeler", lacks: "object", message: "A solid that is more than a plain shape is left out, since the modeler is not loaded yet." });
            return null;
        }
        const key = this.keyOf(solid), slot = `${node}|${n}`;
        let made = cache.get(key), ms = 0;
        if (!made || made.unmended) {
            const before = made || node === "" ? null : this.before(slot, key);
            if (before) return before;
            const now = this.host.now ?? (() => performance.now());
            const from = now();
            const mended = mendedSolid(key, this.build);
            ms = now() - from;
            cache.put(key, (made = { ...mended, ms }));
        }
        const unset = this.unset(solid);
        for (const issue of unset) tell(issue);
        const flat = solid.flattened();
        for (const issue of made.issues) tell(stepIssue(issue, flat, "gone"));
        for (const lack of made.lacks ?? []) tell(stepIssue(lack, flat, lack.what));
        if (unset.length === 0 && made.mesh) for (const { of, ...note } of fineness(made.notes, flat.recipe.nodes, made.lacks)) tell(stepIssue(note, flat, of));
        const slow = this.watch(slot, solid, key, this.host.playing() ? ms : 0);
        if (slow) tell(slow);
        return made.mesh;
    }

    /** The mesh to show while the worker builds the one of `key`. Null if it is to be built now. */
    private before(slot: string, key: string): SolidMesh | null {
        const m = this.moving.get(slot);
        if (!m || !this.ahead || !this.host.live?.()) return null;
        if (this.host.playing() && (m.still < EDITED || (m.asked !== null && m.asked !== key))) return null;
        const shown = cache.get(m.shown);
        if (!shown?.mesh || !(shown.ms !== undefined && shown.ms > SLOW_MS)) return null;
        const done = this.ahead.want(key, slot);
        if (!done) return null;
        this.waiting.add(done);
        m.asked = key;
        return shown.mesh;
    }

    /** The recipe with its letters as lines. */
    private keyOf(solid: Solid): string {
        if (solid.texts.length === 0) return solid.key;
        const letters = this.host.letters();
        const fonts = letters?.fonts() ?? 0;
        if (fonts !== this.shapedWith) {
            this.shaped.clear();
            this.shapedWith = fonts;
        }
        const shape = (path: unknown): unknown => {
            const of = (Array.isArray(path) ? path : [path]).flatMap((p) => {
                const text = solidTextOf(p);
                return text ? this.lines(text, letters) : [p];
            });
            return of.length === 0 ? { circle: 0 } : of;
        };
        const { nodes, ...rest } = solid.recipe;
        const out: Record<string, unknown> = {};
        for (const [name, step] of Object.entries(nodes)) {
            const sections = step.sections as { path: unknown }[] | undefined;
            out[name] = { ...step, ...(step.path !== undefined && { path: shape(step.path) }), ...(sections && { sections: sections.map((s) => ({ ...s, path: solidTextOf(s.path) ? shape(s.path) : s.path })) }) };
        }
        return JSON.stringify({ ...rest, nodes: out });
    }

    /** What letters have no font to be set in. */
    private unset(solid: Solid): RenderIssue[] {
        if (solid.texts.length === 0) return [];
        const letters = this.host.letters(), told = new Map<string, RenderIssue>();
        for (const text of solid.texts) {
            const family = text.fontFamily;
            if (text.text.trim() === "" || (family !== "" && letters?.has(family))) continue;
            const words = JSON.stringify(text.text.slice(0, 32));
            told.set(family, {
                kind: "missing",
                feature: `3d:font:${family}`,
                message: family === ""
                    ? `The letters ${words} of a solid are left out: they name no font. Give them a \`fontFamily\` the project has.`
                    : `The letters ${words} of a solid are left out: no font "${family}" was found. Add it to the project's fonts, or name one it has as \`fontFamily\`.`,
            });
        }
        return [...told.values()];
    }

    private lines(text: Letters, letters: LetterShaper | null): unknown[] {
        const key = JSON.stringify(text);
        let made = this.shaped.get(key);
        if (!made) {
            made = letters ? linesOf(text, letters) : [];
            if (this.shaped.size > 256) this.shaped.clear();
            this.shaped.set(key, made);
        }
        return made;
    }

    private watch(slot: string, solid: Solid, key: string, ms: number): RenderIssue | null {
        if (this.moving.size >= WATCHED && !this.moving.has(slot)) this.moving.clear();
        let m = this.moving.get(slot);
        if (!m) this.moving.set(slot, (m = { solid, shown: key, asked: null, builds: 0, ms: 0, still: 0, slow: null }));
        [m.shown, m.asked] = [key, null];
        if (m.solid === solid || m.solid.key === solid.key) {
            if (++m.still >= STILL) [m.builds, m.ms, m.slow] = [0, 0, null];
            return m.slow;
        }
        m.still = 0;
        // What comes out of the cache costs nothing, as in a loop that was played before.
        if (ms > 0) {
            m.builds++;
            m.ms += ms;
            if (m.builds >= SLOW_BUILDS && m.ms / m.builds > SLOW_MS) m.slow = slowIssue(m.solid, solid, m.ms / m.builds);
        }
        m.solid = solid;
        return m.slow;
    }
}

const SAID = {
    gone: "A solid is missing from the picture",
    step: "A solid is drawn without one step",
    fineness: "A solid is drawn coarser than it asks for",
    note: "In a solid",
} as const;

/** What was wrong with, or is worth knowing about, a step of a solid, in the words its author built it with. */
export function stepIssue({ step, message }: StepNote, flat: ReturnType<Solid["flattened"]>, of: keyof typeof SAID): RenderIssue {
    const at = step === null ? "" : flat.path(step);
    const fields: Readonly<Record<string, unknown>> = step === null ? {} : flat.recipe.nodes?.[step] ?? {};
    // An edit's fields are not the sculpture's.
    const field = /^edit \d/.test(message) ? undefined : [...message.matchAll(/`([^`]+)`/g)].map((m) => m[1]).find((f) => f in fields);
    const where = [at, field].filter(Boolean).join(", ");
    const said = /[.?!]$/.test(message) ? message : `${message}.`;
    // All edits of a sculpture are one step, so what is said about one mustn't hide the next. Without its numbers, or a tween would say it anew each frame.
    const about = fields.op === "sculpt" ? `:${message.replace(/(edit )?-?\d[\d.e-]*/g, (m, edit?: string) => (edit ? m : "#")).slice(0, 80)}` : "";
    return {
        kind: "data",
        feature: `3d:solid:${where ? where + about : message}`,
        ...(of !== "note" && { lacks: of === "gone" ? "object" as const : "detail" as const }),
        message: `${SAID[of]}${where ? `${of === "note" ? "," : ":"} ${where}` : ""}: ${said}`,
    };
}

const LONGER = /^its triangles are ([\d.e-]+) long, where its size asks for ([\d.e-]+): that would take too much work(.*)$/;
const TOO_THIN = /it is only \S+ thick|it is too small for the triangles there|with a `detail` of/;

/** The notes of a build, with those on how long a sculpture's triangles are saying what that costs, and what to do. */
function fineness(notes: readonly StepNote[], nodes: Readonly<Record<string, Readonly<Record<string, unknown>>>>, lacks: MadeSolid["lacks"] = []): (StepNote & { of: "note" | "fineness" })[] {
    const longer = new Map(notes.flatMap((n) => { const m = LONGER.exec(n.message); return m && n.step !== null ? [[n.step, m] as const] : []; }));
    const told = new Set([...notes, ...lacks].filter((n) => TOO_THIN.test(n.message)).map((n) => n.step));
    const out: (StepNote & { of: "note" | "fineness" })[] = notes.filter((n) => longer.get(n.step ?? "")?.input !== n.message).map((n) => ({ ...n, of: "note" }));
    for (const [step, f] of Object.entries(nodes)) {
        const m = longer.get(step);
        if (f.op !== "sculpt" || (!m && told.has(step))) continue;
        const coarse = coarseForms(f, m ? Number(m[1]) : undefined);
        const why = m ? `its triangles are ${m[1]} long, where its size asks for ${m[2]}: that would take too much work${m[3]}` : coarse && `its triangles are ${coarse.length} long`;
        if (!why) continue;
        const thin = coarse ? `. ${coarse.count === 1 ? "One of its forms gets" : `${coarse.count} of its forms get`} fewer than three of them across, the finest ${coarse.finest.said}, ${short(coarse.finest.wide)} wide; the smallest that is still drawn right is ${short(coarse.right)} wide` : "";
        out.push({ step, of: m ? "fineness" : "note", message: `${why}${thin}. ${m || !coarse ? "Make" : `Give what is that small a \`detail\` of ${short(coarse.finest.wide / 4)}, or make`} several sculptures of it in a \`Solid.group\`, one for each region, and each gets triangles as fine as its own size asks for` });
    }
    return out;
}

const short = (v: number) => Number(v.toPrecision(2));

function slowIssue(before: Solid, now: Solid, ms: number): RenderIssue {
    const a = before.recipe.nodes, flat = now.flattened(), b = flat.recipe.nodes;
    let where = "its steps";
    for (const name of Object.keys(b)) {
        const field = Object.keys(b[name]).find((f) => JSON.stringify(a[name]?.[f]) !== JSON.stringify(b[name][f]));
        if (field) {
            where = `\`${field}\` of ${flat.path(name)}`;
            break;
        }
    }
    return {
        kind: "data",
        feature: "3d:solid:slow",
        message: `A solid is built anew for every frame, ${Math.round(ms)} ms each, because ${where} changes, so playback can't keep up. Animate the node's own \`position\`, \`rotation\` or \`scale\` instead, which cost nothing, or draw the part that moves as a node of its own.`,
    };
}

/** Letters are shaped this large, so that small ones are as exact, and made smaller after. */
const EM = 100;
/** Steps for each curve of a letter. */
const CURVE = 6;

type Letters = NonNullable<ReturnType<typeof solidTextOf>>;

function linesOf(text: Letters, shaper: LetterShaper): { points: [number, number][] }[] {
    const size = text.fontSize;
    if (!(size > 0) || text.text === "") return [];
    const run = { text: text.text, size: EM, family: text.fontFamily, weight: text.fontWeight, italic: text.italic, letterSpacing: ((text.letterSpacing ?? 0) * EM) / size };
    const made = shaper.textOutlines({ runs: [run], align: "center", verticalAlign: "center" });
    const points: number[] = [], counts: number[] = [];
    for (const r of made?.runs ?? []) {
        let n = 0;
        const line = polyline(r.path, CURVE);
        for (let i = 0; i <= line.length; i += 2) {
            if (i < line.length && !Number.isNaN(line[i])) {
                points.push(line[i], line[i + 1]);
                n++;
            } else if (n > 0) {
                counts.push(n);
                n = 0;
            }
        }
    }
    const flat = shaper.mergeRings(new Float32Array(points), new Uint32Array(counts));
    const out: { points: [number, number][] }[] = [];
    const k = size / EM;
    for (let i = 0; i < flat.length; ) {
        const n = flat[i++], ring: [number, number][] = [];
        // y goes down where text is laid out.
        for (let j = 0; j < n; j++, i += 2) ring.push([flat[i] * k, 0 - flat[i + 1] * k]);
        out.push({ points: ring });
    }
    return out;
}
