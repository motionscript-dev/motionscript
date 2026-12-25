// The solid modeler (crates/model), which makes meshes out of recipes: a WASM file of its own, asked for by the first
// frame that draws more than a plain shape. A Node host has it in its addon instead.

import type { Lack } from "./solid-mend";
import type { SolidMesh } from "./solids";

/** What a build gives: no buffers where `told` has issues. */
export interface RawSolid {
    positions: Float32Array;
    normals: Float32Array;
    uvs: Float32Array;
    indices: Uint32Array;
    /** Start, count and part of each run of indices. */
    groups: Uint32Array;
    /** JSON: `{ parts, notes, issues, hash }`. */
    told: string;
}

export type BuildSolid = (recipe: string) => RawSolid;

/** About one step of a recipe, by its name there. */
export interface StepNote {
    step: string | null;
    message: string;
}

/** What one recipe comes to, however often it is asked for. */
export interface MadeSolid {
    /** Null where the recipe is wrong; `issues` say why. */
    mesh: SolidMesh | null;
    issues: readonly StepNote[];
    notes: readonly StepNote[];
    /** What the mesh is without, or coarser than, since a step couldn't be done (`solid-mend.ts`). */
    lacks?: readonly Lack[];
    /** It came from the worker, which only says what is wrong. */
    unmended?: boolean;
    /** What it took to build. */
    ms?: number;
}

/** The WASM file's exports (crates/model/src/wasm.rs). */
export interface ModelerExports {
    memory: WebAssembly.Memory;
    reserve(bytes: number): number;
    build(at: number, bytes: number): number;
    buffers(built: number, out: number): void;
    release(built: number): void;
}

/** Closes over nothing: `solid-worker.ts` sends its text to a worker. */
export function connect(m: ModelerExports): BuildSolid {
    const room = m.reserve(48);
    return (recipe) => {
        const bytes = new TextEncoder().encode(recipe);
        const at = m.reserve(bytes.length);
        new Uint8Array(m.memory.buffer, at, bytes.length).set(bytes);
        const built = m.build(at, bytes.length);
        m.buffers(built, room);
        const w = new Uint32Array(m.memory.buffer, room, 12);
        const floats = (i: number) => new Float32Array(m.memory.buffer.slice(w[i], w[i] + w[i + 1] * 4));
        const words = (i: number) => new Uint32Array(m.memory.buffer.slice(w[i], w[i] + w[i + 1] * 4));
        const told = new TextDecoder().decode(new Uint8Array(m.memory.buffer, w[10], w[11]));
        const out = { positions: floats(0), normals: floats(2), uvs: floats(4), indices: words(6), groups: words(8), told };
        m.release(built);
        return out;
    };
}

/** An instance whose memory grew past this is replaced, since WASM never gives any back. */
const MOST_MEMORY = 512 << 20;

function builder(module: WebAssembly.Module): BuildSolid {
    let m: ModelerExports | null = null;
    let build: BuildSolid;
    return (recipe) => {
        if (!m) build = connect((m = new WebAssembly.Instance(module, {}).exports as unknown as ModelerExports));
        try {
            const out = build(recipe);
            if (m.memory.buffer.byteLength > MOST_MEMORY) m = null;
            return out;
        } catch (e) {
            // It trapped (out of memory, most likely), and what is left in it can't be trusted.
            m = null;
            const message = `the modeler gave up on it (${e instanceof Error ? e.message : String(e)}). Try fewer copies, segments or subdivisions`;
            return refused(message);
        }
    };
}

function refused(message: string): RawSolid {
    const none = new Float32Array(0), nothing = new Uint32Array(0);
    return { positions: none, normals: none, uvs: none, indices: nothing, groups: nothing, told: JSON.stringify({ parts: [], notes: [], issues: [{ step: null, message }] }) };
}

/** The file, compiled, and what builds with it on this thread. */
export interface WasmModeler {
    module: WebAssembly.Module;
    build: BuildSolid;
}

let source: string | URL | undefined;
let loading: Promise<WasmModeler> | null = null;

/** Where `ms_model.wasm` is served; defaults to beside this module. */
export function setModelerUrl(url: string | URL | undefined): void {
    source = url;
}

/** Loads the file once per page. A load that failed is forgotten, so the next asks again. */
export function loadModeler(): Promise<WasmModeler> {
    loading ??= fetchModule().then((module) => ({ module, build: builder(module) })).catch((e) => {
        loading = null;
        throw e;
    });
    return loading;
}

async function fetchModule(): Promise<WebAssembly.Module> {
    // Written so that a bundler sees the file (`vite.lib.config.ts` has it beside the entry).
    const url = source ?? new URL("../../pkg/ms_model.wasm", import.meta.url);
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${String(url)}: HTTP ${res.status}`);
    const type = res.headers.get("content-type") ?? "";
    return type.startsWith("application/wasm") ? WebAssembly.compileStreaming(res) : WebAssembly.compile(await res.arrayBuffer());
}

/** What was built, as geometry the encoder takes. */
export function madeSolid(key: string, raw: RawSolid): MadeSolid {
    const { parts, notes, issues } = JSON.parse(raw.told) as { parts: string[]; notes: StepNote[]; issues: StepNote[] };
    if (issues.length > 0) return { mesh: null, issues, notes };
    const named: { name: string; start: number; count: number }[] = [];
    for (let i = 0; i < raw.groups.length; i += 3) named.push({ name: parts[raw.groups[i + 2]] ?? "", start: raw.groups[i], count: raw.groups[i + 1] });
    return {
        mesh: { type: "buffer", solid: key, position: raw.positions, normal: raw.normals, uv: raw.uvs, index: raw.indices, parts: named, staticData: true },
        issues,
        notes,
    };
}

