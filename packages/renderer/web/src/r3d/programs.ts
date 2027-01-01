// User shaders and GPU programs in a 3D scene's word stream (crates/render3d/src/scene/read.rs, v5): a shader goes as the
// id of its compiled program with its `Params`, textures and buffers; a GPU program as the resources it keeps and the
// passes that fill them. The shader's inputs are named in a packed source, which the renderer declares bindings from
// (crates/renderer/src/user_shader3d.rs `unpack`).

import {
    forEachProgram3D, Graphics3D, isGpuBufferRef3D, isGpuTextureRef3D, isWrittenPass3D, sameSurfaces3D, simKey3D, simSteps3D, simUniforms3D, Solid, SURFACE_PLACE,
    type GpuBufferRef3D, type GpuPass3D, type GpuProgram3D, type GpuScenePass3D, type GpuTextureRef3D, type FoundSurface3D, type Meshes3D, type RenderIssue,
    type ShaderSource3D, type ShaderUniforms3D, type Sim3D, type Texture3D,
} from "@motionscript/core";
import { SurfaceTable } from "./surfaces";
import { packParams, shaderPlace, type ShaderScope, type UserProgram } from "../user-shaders";

/** What the encoder needs of the word writer. */
export interface WordWriter {
    u(v: number): void;
    f(v: number | undefined): void;
    words(a: ArrayLike<number>): void;
}

/** Compiles (or finds) the program for a packed source. */
export interface ProgramHost {
    program(scope: ShaderScope, packed: string): UserProgram;
}

export const NONE = 0xffffffff;

/** What a picture lacks where a shader of this kind isn't drawn: without a sky, an air, a lighting, a layer, a tone curve or a last pass over it the objects are still there. */
export const shaderLacks = (scope: string): RenderIssue["lacks"] => (["sky", "post", "air", "lighting", "light", "mask", "tone"].includes(scope) ? "detail" : "object");

type InputTexture = Texture3D | GpuTextureRef3D;

/** A node's shader time, and who to name in an issue. */
export interface ShaderScope3D {
    node: string;
    time: number;
}

const SEP = { item: "\u001e", field: "\u001f", start: "\u0001", end: "\u0002" };
const KIND: Record<GpuPass3D["kind"], number> = { texel: 5, element: 6, kernel: 7, draw: 8, scene: 16 };
const FORMATS = ["rgba16float", "r32float", "rgba32float", "rgba8unorm"];
const TOPOLOGY = ["triangle-list", "point-list", "line-list", "triangle-strip", "line-strip"];
const BLEND: Record<string, number> = { none: 0, normal: 1, additive: 2, multiply: 3, subtractive: 4 };

const word = (name: string) => new RegExp(`\\b${name}\\b`, "g");

/** The module-scope struct declarations of WGSL `source`, by name. */
export function structsOf(source: string): Map<string, string> {
    const out = new Map<string, string>();
    const text = source.replace(/\/\/[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
    for (const m of text.matchAll(/\bstruct\s+([A-Za-z_]\w*)\s*\{[^}]*\}/g)) out.set(m[1], m[0]);
    return out;
}

/** The struct declarations a program's buffers are typed with: its `types`, and what a one-function pass declares. */
function programStructs(program: GpuProgram3D): Map<string, string> {
    const out = structsOf(program.types);
    for (const pass of [...program.passes, ...(program.init ?? [])].filter(isWrittenPass3D)) {
        for (const [name, text] of structsOf(pass.source)) if (name !== "Params" && !out.has(name)) out.set(name, text);
    }
    return out;
}

/** The struct names `text` uses among `known`, itself aside. */
function uses(text: string, known: ReadonlyMap<string, string>): string[] {
    return [...known.keys()].filter((name) => new RegExp(`\\b${name}\\b`).test(text));
}

/**
 * A buffer's element type as another shader reads it, with the structs it needs added to `types`. A struct the
 * shader already declares is left to it; one that differs from a struct of the same name is renamed after the buffer.
 */
function elementType(ref: GpuBufferRef3D, name: string, own: ReadonlyMap<string, string>, types: Map<string, string>): string {
    const spec = ref.program.bufferSpecs[ref.buffer];
    let type = (spec?.type ?? "f32").replace(/^\s*atomic\s*<(.*)>\s*$/, "$1").trim();
    const known = programStructs(ref.program);
    const wanted = new Set<string>();
    const add = (text: string) => {
        for (const n of uses(text, known)) if (!wanted.has(n)) { wanted.add(n); add(known.get(n)!.replace(word(n), "")); }
    };
    add(type);
    for (const struct of wanted) {
        if (own.has(struct)) continue;
        const text = known.get(struct)!;
        const there = types.get(struct);
        if (there === undefined || there === text) {
            types.set(struct, text);
            continue;
        }
        const renamed = `${struct}_${name}`;
        types.set(renamed, text.replace(word(struct), renamed));
        type = type.replace(word(struct), renamed);
    }
    return type;
}

function textureItem(name: string, texture: InputTexture): string {
    if (!isGpuTextureRef3D(texture)) return ["tex", name, "2d", "1"].join(SEP.field);
    const spec = texture.program.textureSpecs[texture.texture];
    return ["tex", name, spec?.size.length === 3 ? "3d" : "2d", spec?.format.endsWith("32float") ? "0" : "1"].join(SEP.field);
}

function pack(items: string[], types: Iterable<string>, source: string): string {
    const declared = [...types].join("\n");
    if (declared) items.push(["types", declared].join(SEP.field));
    return items.length ? `${SEP.start}${items.join(SEP.item)}${SEP.end}${source}` : source;
}

/** A shader with its inputs named: what a host validates. Textures come first, then buffers, as they are written. */
export function packShader(shader: Pick<ShaderSource3D, "source" | "textures" | "buffers">): string {
    const items = Object.entries(shader.textures ?? {}).map(([name, t]) => textureItem(name, t));
    const buffers = Object.entries(shader.buffers ?? {});
    const own = buffers.length ? structsOf(shader.source) : new Map<string, string>();
    const types = new Map<string, string>();
    for (const [name, ref] of buffers) items.push(["buf", name, elementType(ref, name, own, types)].join(SEP.field));
    return pack(items, types.values(), shader.source);
}

/** The inputs of one pass, in the order they are declared, with what each is bound to. */
function passInputs(program: GpuProgram3D, pass: Exclude<GpuPass3D, GpuScenePass3D>): { packed: string; bound: [kind: number, at: number][] } {
    const buffers = Object.keys(program.bufferSpecs), grids = Object.keys(program.textureSpecs);
    const items: string[] = [];
    const bound: [number, number][] = [];
    const kernel = pass.kind === "kernel";
    const written = pass.kind === "draw" ? new Set(pass.targets) : new Set(typeof pass.over === "string" && !kernel ? [pass.over] : []);
    grids.forEach((name, i) => {
        if (written.has(name)) return;
        const spec = program.textureSpecs[name];
        const dim = spec.size.length === 3 ? "3d" : "2d";
        items.push(kernel ? ["grid", name, dim, spec.format].join(SEP.field) : ["tex", name, dim, spec.format.endsWith("32float") ? "0" : "1"].join(SEP.field));
        bound.push([0, buffers.length + i]);
    });
    buffers.forEach((name, i) => {
        if (written.has(name)) return;
        const type = program.bufferSpecs[name].type;
        items.push(kernel ? ["state", name, type].join(SEP.field) : ["buf", name, type.replace(/^\s*atomic\s*<(.*)>\s*$/, "$1")].join(SEP.field));
        bound.push([0, i]);
    });
    const own = structsOf(`${program.types}\n${pass.source}`);
    const types = new Map<string, string>();
    Object.entries(program.inputs.textures ?? {}).forEach(([name, t], i) => {
        items.push(textureItem(name, t));
        bound.push([1, i]);
    });
    Object.entries(program.inputs.buffers ?? {}).forEach(([name, ref], i) => {
        items.push(["buf", name, elementType(ref, name, own, types)].join(SEP.field));
        bound.push([2, i]);
    });
    Object.keys(program.inputs.surfaces ?? {}).forEach((name, i) => {
        items.push(["surface", name].join(SEP.field));
        bound.push([3, i]);
    });
    return { packed: pack(items, [program.types, ...types.values()].filter(Boolean), pass.source), bound };
}

/** Uniform values as `Params` takes them. */
function values(uniforms: ShaderUniforms3D | undefined): Record<string, number | readonly number[]> {
    const out: Record<string, number | readonly number[]> = {};
    for (const [name, v] of Object.entries(uniforms ?? {})) out[name] = typeof v === "boolean" ? (v ? 1 : 0) : v;
    return out;
}

/** A pass's uniforms among a sim's: the program's own, then what the pass adds under `<prefix>.<name>` (`simUniforms3D`). */
function passUniforms(all: ShaderUniforms3D, prefix: string): ShaderUniforms3D {
    const out: Record<string, ShaderUniforms3D[string]> = {};
    for (const name in all) if (!name.includes(".")) out[name] = all[name];
    for (const name in all) if (name.startsWith(`${prefix}.`)) out[name.slice(prefix.length + 1)] = all[name];
    return out;
}

/** A buffer's starting bytes: integers as they are for an integer type, else floats. */
const initWords = new WeakMap<object, Uint32Array>();
function wordsOfInit(init: ArrayLike<number>, type: string): Uint32Array {
    let words = initWords.get(init as object);
    if (!words) {
        const whole = init instanceof Uint32Array || init instanceof Int32Array || /^\s*(atomic\s*<\s*)?(u32|i32|vec[234][ui]|vec[234]<[ui]32>)/.test(type);
        words = whole ? Uint32Array.from(init, (v) => v >>> 0) : new Uint32Array(Float32Array.from(init).buffer);
        initWords.set(init as object, words);
    }
    return words;
}

/**
 * The GPU programs one scene draws with, by the node that drew them and their structure: a program built afresh every
 * frame keeps its slot, and so its state. One table per renderer scene, beside its texture and geometry tables.
 */
export class ProgramTable {
    private next = 0;
    private slots = new Map<string, number>();
    private live = new Map<string, { slot: number; program: GpuProgram3D; scope: ShaderScope3D }>();
    private order: string[] = [];
    readonly surfaces = new SurfaceTable();

    begin(): void {
        this.live.clear();
        this.order = [];
        this.surfaces.begin();
    }

    /** The slot of `program` as `scope` draws with it; what it reads comes before it. */
    slot(program: GpuProgram3D, scope: ShaderScope3D): number {
        let key = simKey3D(scope.node, program);
        let known = this.live.get(key);
        // Two that draw the scene in different materials or ask about other shapes, for which a key says nothing.
        while (known && !madeOfTheSame(known.program, program)) known = this.live.get(key += "'");
        if (known) return known.slot;
        let slot = this.slots.get(key);
        if (slot === undefined) this.slots.set(key, (slot = this.next++));
        this.live.set(key, { slot, program, scope });
        for (const t of Object.values(program.inputs.textures ?? {})) if (isGpuTextureRef3D(t)) this.slot(t.program, scope);
        for (const b of Object.values(program.inputs.buffers ?? {})) if (isGpuBufferRef3D(b)) this.slot(b.program, scope);
        for (const { material } of scenePasses(program)) {
            if (material) forEachProgram3D(new Graphics3D().mesh(Solid.box(), { material }), (read) => this.slot(read, scope));
        }
        this.order.push(key);
        return slot;
    }

    /** Ends a frame: what to write, in the order it runs. */
    end(): { slot: number; program: GpuProgram3D; scope: ShaderScope3D }[] {
        for (const key of this.slots.keys()) if (!this.live.has(key)) this.slots.delete(key);
        return this.order.map((key) => this.live.get(key)!);
    }
}

const scenePasses = (program: GpuProgram3D) => program.passes.filter((pass) => pass.kind === "scene");

function madeOfTheSame(a: GpuProgram3D, b: GpuProgram3D): boolean {
    if (a === b) return true;
    const [of, other] = [scenePasses(a), scenePasses(b)];
    return sameSurfaces3D(a, b) && of.every(({ material }, i) => material === other[i].material || materialText(material) === materialText(other[i].material));
}

/** A material as text; a program it reads is told by its key. */
function materialText(material: GpuScenePass3D["material"]): string | undefined {
    return JSON.stringify(material, (_, v: unknown) => (isGpuTextureRef3D(v) || isGpuBufferRef3D(v) ? { ...v, program: simKey3D("", v.program) } : v));
}

/** The resource of a ref, as the stream names it. */
function resourceOf(ref: GpuBufferRef3D | GpuTextureRef3D): number {
    const buffers = Object.keys(ref.program.bufferSpecs);
    if ("buffer" in ref) return buffers.indexOf(ref.buffer);
    return buffers.length + Object.keys(ref.program.textureSpecs).indexOf(ref.texture);
}

/** What the programs of a scene ask about: where the triangles come from, and the scene's own. */
export interface Asking {
    readonly meshes: Meshes3D;
    surfacesOf(node: string, program: GpuProgram3D): readonly FoundSurface3D[];
}

/** Writes shaders and programs for one scene. */
export class ShaderWriter {
    /** What every surface under one lighting asks again. */
    private readonly known = new Map<ShaderSource3D, { at: ShaderScope3D; program: UserProgram | null; params: ArrayLike<number> }>();

    constructor(
        private readonly w: WordWriter,
        private readonly host: ProgramHost | undefined,
        private readonly table: ProgramTable | undefined,
        /** Writes a picture's use: 1 and the picture, or 0. */
        private readonly texture: (texture: Texture3D) => void,
        private readonly sampler: (ref: GpuTextureRef3D) => number,
        private readonly report: { unsupported: Set<string>; issues?: RenderIssue[] },
    ) {}

    private issue(kind: "shader" | "params" | "data", node: string, feature: string, message: string, lacks?: RenderIssue["lacks"], place?: Pick<RenderIssue, "at">): void {
        this.report.issues?.push({ kind, feature, message, ...place, ...(lacks && { lacks }), ...(node && { nodeId: node }) });
    }

    private compiled(scope: ShaderScope, packed: string, at: ShaderScope3D): UserProgram | null {
        if (!this.host) {
            this.report.unsupported.add(`shader:${scope}`);
            return null;
        }
        const p = this.host.program(scope, packed);
        const d = p.report.diagnostics[0] ?? (p.state === "failed" ? p.browser.find((m) => m.message.startsWith("error")) ?? p.browser[0] : undefined);
        if (p.state === "failed") {
            const where = d?.line ? ` (line ${d.line}:${d.column})` : "";
            this.issue("shader", at.node, `3d:${scope}`, `A 3D ${scope} shader does not compile${where}: ${d?.message ?? "the GPU refused it"}`, shaderLacks(scope), shaderPlace(packed, d));
            return null;
        }
        return p;
    }

    private params(p: UserProgram, scope: ShaderScope, uniforms: ShaderUniforms3D | undefined, at: ShaderScope3D): Uint32Array {
        const given = values(uniforms);
        for (const f of p.report.fields) {
            if (!(f.name in given)) this.issue("params", at.node, `params:${f.name}`, `A 3D ${scope} shader's Params.${f.name} is given no value, so it reads 0.`);
        }
        return packParams(p.report.fields, p.report.size, given);
    }

    private list(words: ArrayLike<number>): void {
        this.w.u(words.length);
        this.w.words(words);
    }

    private textureUse(t: InputTexture, at: ShaderScope3D): void {
        if (!isGpuTextureRef3D(t)) {
            this.texture(t);
            return;
        }
        this.w.u(2);
        this.ref(t, at);
        this.w.u(this.sampler(t));
    }

    /** A resource of a program, or nothing. */
    ref(ref: GpuBufferRef3D | GpuTextureRef3D | undefined, at: ShaderScope3D): void {
        if (!ref || !this.table) {
            this.w.u(NONE);
            this.w.u(0);
            return;
        }
        this.w.u(this.table.slot(ref.program, at));
        this.w.u(resourceOf(ref));
    }

    /** Whether a draw's shader compiles; one that doesn't is reported. */
    compiles(scope: ShaderScope, s: ShaderSource3D, at: ShaderScope3D): boolean {
        return !this.host || this.compiled(scope, packShader(s), at) !== null;
    }

    /** A shader as a draw uses it, and its program. */
    shader(scope: ShaderScope, s: ShaderSource3D, at: ShaderScope3D): UserProgram | null {
        let known = this.known.get(s);
        if (known?.at !== at) {
            const program = this.compiled(scope, packShader(s), at);
            this.known.set(s, (known = { at, program, params: program ? this.params(program, scope, s.uniforms, at) : [] }));
        }
        const p = known.program;
        this.w.u(p ? p.id : NONE);
        // Only what reads the clock carries it: a scene redraws when its words change.
        this.w.f(p && usesTime(p) ? at.time : 0);
        this.list(known.params);
        const textures = Object.values(s.textures ?? {}), buffers = Object.values(s.buffers ?? {});
        this.w.u(textures.length);
        for (const t of textures) this.textureUse(t, at);
        this.w.u(buffers.length);
        for (const b of buffers) this.ref(b, at);
        return p;
    }

    /** Every program the scene drew with, what each reads before it. `scenePass` writes which objects one of those draws, and of what. */
    programs(sims: readonly Sim3D[], asking: Asking, scenePass: (pass: GpuScenePass3D, at: ShaderScope3D) => void): void {
        // What a program's own inputs name is slotted while it is written, so the list is taken once.
        const list = this.table?.end() ?? [];
        this.w.u(list.length);
        for (const { slot, program, scope } of list) {
            const sim = program.gpu === "sim";
            const step = sim ? program.step ?? 0 : 0;
            const key = sim ? simKey3D(scope.node, program) : "", track = sim ? sims.find((t) => t.key.startsWith(key) && madeOfTheSame(t.program, program))?.track : undefined;
            const rows: readonly ShaderUniforms3D[] = track && track.values.length ? track.values : [simUniforms3D(program)];
            const compile = (passes: readonly GpuPass3D[] | undefined, prefix: string) => (passes ?? []).map((pass, i) => {
                if (!isWrittenPass3D(pass)) return { pass, bound: [], name: `${prefix}${i}`, p: null };
                const { packed, bound } = passInputs(program, pass);
                return { pass, bound, name: `${prefix}${i}`, p: this.compiled(pass.kind, packed, scope) };
            });
            const init = compile(program.init, "init."), passes = compile(program.passes, "");
            const timed = !sim && passes.some((x) => x.p && usesTime(x.p));
            this.w.u(slot);
            this.w.f(timed ? scope.time : 0);
            this.w.f(step);
            this.w.u(sim ? Math.max(1, Math.round((program.checkpoint ?? 2) / step)) : 0);
            this.w.u(sim ? simSteps3D(scope.time, step) : 0);
            this.w.f(program.seed ?? 0);
            const buffers = Object.values(program.bufferSpecs), grids = Object.values(program.textureSpecs);
            this.w.u(buffers.length + grids.length);
            for (const b of buffers) {
                this.w.u(0);
                this.w.u(b.count);
                this.list(b.init ? wordsOfInit(b.init, b.type) : []);
            }
            for (const g of grids) {
                this.w.u(1);
                const [width, height, depth = 1] = g.size === "frame" ? [0, 0] : g.size;
                this.w.u(width); this.w.u(height); this.w.u(depth);
                this.w.u(g.size.length === 3 ? 1 : 0);
                this.w.u(Math.max(0, FORMATS.indexOf(g.format)));
            }
            const textures = Object.values(program.inputs.textures ?? {}), inputs = Object.values(program.inputs.buffers ?? {});
            this.w.u(textures.length);
            for (const t of textures) this.textureUse(t, scope);
            this.w.u(inputs.length);
            for (const b of inputs) this.ref(b, scope);
            // Until a mesh it asks about is here it doesn't run, as when a shader of it isn't ready.
            let ready = true;
            if (program.inputs.surfaces) ready = this.surfaces(program, scope, track?.surfaces ?? asking.surfacesOf(scope.node, program), track?.reshaped ?? [], track ? rows : null, asking.meshes);
            else this.w.u(0);
            for (const group of [init, passes]) {
                this.w.u(group.length);
                for (const x of group) {
                    this.pass(program, x.pass, x.bound, ready ? x.p : null, x.name, rows, scope);
                    if (x.pass.kind === "scene") scenePass(x.pass, scope);
                }
            }
        }
    }

    /** Whether all of them are here. */
    private surfaces(program: GpuProgram3D, at: ShaderScope3D, found: readonly FoundSurface3D[], reshaped: readonly string[], rows: readonly ShaderUniforms3D[] | null, meshes: Meshes3D): boolean {
        let ready = true;
        this.w.u(found.length);
        for (const s of found) {
            const say = (message: string) => this.issue("data", at.node, `gpu:surface:${s.name}`, `The surface "${s.name}" ${message}`);
            const id = s.problem === undefined ? this.table!.surfaces.slot(s, meshes) : null;
            if (s.problem !== undefined) say(`finds nothing: ${s.problem}`);
            else if (id === null) ready = false;
            else if (id === "bare") say(s.part ? `finds nothing: nothing of it is called "${s.part}".` : "finds nothing: it has no triangles.");
            if (reshaped.includes(s.name)) say("changes its shape or its size while the simulation runs, which keeps to the one it had first. It may move and turn. Let its size and shape stay as they are, or simulate nothing with it.");
            this.w.u(typeof id === "number" ? id : NONE);
            const places = rows ? rows.map((row) => row[SURFACE_PLACE + s.name] as readonly number[] | undefined) : [s.place];
            this.w.u(places.length);
            for (const place of places) {
                const square = place && place.length === 12 ? squared(place) : null;
                for (let k = 0; k < 12; k++) this.w.f(square ? square[k] : 0);
            }
        }
        return ready;
    }

    private pass(program: GpuProgram3D, pass: GpuPass3D, bound: readonly [number, number][], p: UserProgram | null, name: string, rows: readonly ShaderUniforms3D[], at: ShaderScope3D): void {
        const buffers = Object.keys(program.bufferSpecs), grids = Object.keys(program.textureSpecs);
        const place = (n: string) => {
            const b = buffers.indexOf(n);
            return b >= 0 ? b : buffers.length + grids.indexOf(n);
        };
        this.w.u(KIND[pass.kind]);
        this.w.u(p ? p.id : NONE);
        if (pass.kind === "scene") { this.w.u(0); this.w.u(place(pass.into)); }
        else if (pass.kind === "draw") { this.w.u(0); this.w.u(place(pass.targets[0])); }
        else if (typeof pass.over === "string") { this.w.u(0); this.w.u(place(pass.over)); }
        else { this.w.u(1); for (const n of pass.over) this.w.u(n); }
        this.w.u("repeat" in pass ? pass.repeat : 1);
        const own = name.startsWith("init.") ? rows.slice(0, 1) : rows;
        this.w.u(p ? own.length : 0);
        if (p && pass.kind !== "scene") for (const [i, row] of own.entries()) {
            const given = passUniforms(row, name);
            this.list(i === 0 ? this.params(p, pass.kind, given, at) : packParams(p.report.fields, p.report.size, values(given)));
        }
        this.w.u(bound.length);
        for (const [kind, i] of bound) { this.w.u(kind); this.w.u(i); }
        if (pass.kind !== "draw") {
            this.w.u(0);
            return;
        }
        this.w.u(1);
        this.w.u(pass.count);
        this.w.u(1);
        this.w.u(BLEND[pass.blend ?? "none"] ?? 0);
        this.w.u(Math.max(0, TOPOLOGY.indexOf(pass.topology ?? "triangle-list")));
        this.w.u(pass.blend === undefined || pass.blend === "none" ? 1 : 0);
        this.w.u(pass.targets.length);
        for (const t of pass.targets) this.w.u(place(t));
        this.w.u(pass.indirect === undefined ? NONE : place(pass.indirect));
        this.w.u(pass.depth ? 1 : 0);
    }
}

/** Three rows whose turn is one again: between two frames each number of it is a blend of theirs. */
function squared(m: readonly number[]): number[] {
    let [a, b, c] = [m[0], m[4], m[8]], [d, e, f] = [m[1], m[5], m[9]];
    const l = Math.hypot(a, b, c) || 1;
    a /= l; b /= l; c /= l;
    const along = a * d + b * e + c * f;
    d -= a * along; e -= b * along; f -= c * along;
    const n = Math.hypot(d, e, f) || 1;
    d /= n; e /= n; f /= n;
    return [a, d, b * f - c * e, m[3], b, e, c * d - a * f, m[7], c, f, a * e - b * d, m[11]];
}

/** Whether it is a surface that leaves light to the renderer: one with a `fn surface` (`IS_LIT` in crates/render3d/src/programs.rs). */
export function isLitSurface(p: UserProgram): boolean {
    return ((p.report.uses ?? 0) & 32) !== 0;
}

/** Whether a light's script says what a shadow looks like (`SHADES` there). */
export function castsWritten(p: UserProgram): boolean {
    return ((p.report.uses ?? 0) & 2048) !== 0;
}

/** `USES_TIME` (crates/render3d/src/programs.rs). */
function usesTime(p: UserProgram): boolean {
    return ((p.report.uses ?? 0) & 8) !== 0;
}
