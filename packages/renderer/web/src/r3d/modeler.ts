// The solid modeler (crates/model), which makes meshes out of recipes: a WASM file of its own, asked for by the first
// frame that draws more than a plain shape. A Node host has it in its addon instead.

import type { Lack } from "./solid-mend";
import type { SolidMesh } from "./solids";
import { fitted, measured, MOST_WORN, toWear, wearNote, wornGeometry } from "./wear";
import type { WearWidths3D } from "@motionscript/core";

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

/** The triangles of any mesh. */
export interface MeshToWear {
    positions: Float32Array;
    normals: Float32Array;
    indices: Uint32Array;
}

/** Where a mesh bends (`Worn` in crates/model/src/detail/wear.rs): its own vertices as they are, and new ones after them. */
export interface RawWorn {
    /** Where each new vertex is, the three it lies between, and how much of it is each of theirs. */
    added: Float32Array;
    between: Uint32Array;
    shares: Float32Array;
    /** The mesh's triangles in their order, each as those it was cut into, and for each how many there are now up to its end. */
    indices: Uint32Array;
    ends: Uint32Array;
    /** Per vertex, how sharply the surface bends out there and in: 0 to 1, an edge of 90 degrees 0.75. */
    wear: Float32Array;
    /** False where there was no room or time for triangles as fine as it wants. */
    full: boolean;
}

/** Null for a mesh with too many triangles. `radii`: within which it looks for edges and creases; `most`: how many triangles it may add. */
export type WearMesh = (mesh: MeshToWear, radii: readonly [number, number], most: number) => RawWorn | null;

export interface Modeler {
    build: BuildSolid;
    wear: WearMesh;
}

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
    wear(at: number, corners: number, indices: number, out: number, into: number, most: number): number;
    worn(of: number, out: number): void;
    release_worn(of: number): void;
}

/** Closes over nothing: `solid-worker.ts` sends its text to a worker. */
export function connect(m: ModelerExports): Modeler {
    const room = m.reserve(48);
    const floats = (at: number, n: number) => new Float32Array(m.memory.buffer.slice(at, at + n * 4));
    const words = (at: number, n: number) => new Uint32Array(m.memory.buffer.slice(at, at + n * 4));
    const build: BuildSolid = (recipe) => {
        const bytes = new TextEncoder().encode(recipe);
        const at = m.reserve(bytes.length);
        new Uint8Array(m.memory.buffer, at, bytes.length).set(bytes);
        const built = m.build(at, bytes.length);
        m.buffers(built, room);
        const w = new Uint32Array(m.memory.buffer, room, 12);
        const told = new TextDecoder().decode(new Uint8Array(m.memory.buffer, w[10], w[11]));
        const out = { positions: floats(w[0], w[1]), normals: floats(w[2], w[3]), uvs: floats(w[4], w[5]), indices: words(w[6], w[7]), groups: words(w[8], w[9]), told };
        m.release(built);
        return out;
    };
    const wear: WearMesh = ({ positions, normals, indices }, radii, most) => {
        const corners = positions.length / 3, at = m.reserve(corners * 24 + indices.length * 4);
        new Float32Array(m.memory.buffer, at, corners * 3).set(positions);
        new Float32Array(m.memory.buffer, at + corners * 12, corners * 3).set(normals);
        new Uint32Array(m.memory.buffer, at + corners * 24, indices.length).set(indices);
        const of = m.wear(at, corners, indices.length, radii[0], radii[1], most);
        if (of === 0) return null;
        m.worn(of, room);
        const [added, between, shares, n, index, count, ends, bends, values, full] = new Uint32Array(m.memory.buffer, room, 10);
        const out = { added: floats(added, n), between: words(between, n), shares: floats(shares, n), indices: words(index, count), ends: words(ends, Math.floor(indices.length / 3)), wear: floats(bends, values), full: full !== 0 };
        m.release_worn(of);
        return out;
    };
    return { build, wear };
}

/** An instance whose memory grew past this is replaced, since WASM never gives any back. */
const MOST_MEMORY = 512 << 20;

function modelerOf(module: WebAssembly.Module): Modeler {
    let m: ModelerExports | null = null;
    let modeler: Modeler;
    const run = <T>(work: (modeler: Modeler) => T, lost: (e: unknown) => T): T => {
        if (!m) modeler = connect((m = new WebAssembly.Instance(module, {}).exports as unknown as ModelerExports));
        try {
            const out = work(modeler);
            if (m.memory.buffer.byteLength > MOST_MEMORY) m = null;
            return out;
        } catch (e) {
            // It trapped (out of memory, most likely), and what is left in it can't be trusted.
            m = null;
            return lost(e);
        }
    };
    return {
        build: (recipe) => run(({ build }) => build(recipe), (e) => refused(`the modeler gave up on it (${e instanceof Error ? e.message : String(e)}). Try fewer copies, segments or subdivisions`)),
        wear: (mesh, radii, most) => run(({ wear }) => wear(mesh, radii, most), () => null),
    };
}

function refused(message: string): RawSolid {
    const none = new Float32Array(0), nothing = new Uint32Array(0);
    return { positions: none, normals: none, uvs: none, indices: nothing, groups: nothing, told: JSON.stringify({ parts: [], notes: [], issues: [{ step: null, message }] }) };
}

/** The file, compiled, and what builds with it on this thread. */
export interface WasmModeler extends Modeler {
    module: WebAssembly.Module;
}

let source: string | URL | undefined;
let loading: Promise<WasmModeler> | null = null;

/** Where `ms_model.wasm` is served; defaults to beside this module. */
export function setModelerUrl(url: string | URL | undefined): void {
    source = url;
}

/** Loads the file once per page. A load that failed is forgotten, so the next asks again. */
export function loadModeler(): Promise<WasmModeler> {
    loading ??= fetchModule().then((module) => ({ module, ...modelerOf(module) })).catch((e) => {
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


/** The key of a solid whose edges are measured too: its recipe, which has no line breaks, and the widths. */
export const wornKey = (recipe: string, wear: WearWidths3D | null | undefined) => (wear ? `${recipe}\n${wear.edges} ${wear.creases}` : recipe);

/** What a key of {@link wornKey} asks for. */
export function askedBy(key: string): { recipe: string; wear: WearWidths3D | null } {
    const [recipe, widths] = key.split("\n");
    if (widths === undefined) return { recipe, wear: null };
    const [edges, creases] = widths.split(" ").map(Number);
    return { recipe, wear: { edges, creases } };
}

/** `made` with its edges and creases measured, by `wear` or in `raw` where that was done already. */
export function wornSolid(key: string, made: MadeSolid, widths: WearWidths3D, wear: WearMesh | { raw: RawWorn | null }): MadeSolid {
    if (!made.mesh) return made;
    const mesh = toWear(made.mesh);
    const raw = typeof wear === "function" ? measured(mesh, widths, MOST_WORN, wear) : wear.raw;
    const note = wearNote(raw, mesh.indices.length / 3, fitted(mesh.positions, widths));
    return {
        mesh: raw ? { ...wornGeometry(made.mesh, mesh, raw, widths), solid: key } : made.mesh,
        issues: made.issues,
        lacks: made.lacks,
        notes: note ? [...made.notes, { step: null, message: note }] : made.notes,
    };
}
