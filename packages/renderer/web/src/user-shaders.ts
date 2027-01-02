// User shaders: WGSL fills, effects and brushes written against the contract in
// DESIGN.md §6.3. naga (in the WASM) validates and reflects a source at once;
// the browser then compiles it on its own time. What draws with one that is
// still compiling isn't shown until it is there (`WgpuBackend.prepare`), and
// one that fails is drawn without: a fill or brush draws nothing, an effect
// passes its input through.

import { validate_shader } from "../pkg/ms_renderer.js";
import type { RenderIssue } from "@motionscript/core";
import type { Renderer } from "../pkg/ms_renderer.js";

/** What a shader is: a 2D fill, effect or brush, or one of 3D's (a surface, a sky, a post pass, a generated texture…). */
export type ShaderScope = "fill" | "effect" | "surface" | "sky" | "post" | "texel" | "element" | "kernel" | "draw" | "volume" | "air" | "brush" | "lighting" | "light" | "mask" | "tone";

/** One problem in an author's source. `line`/`column` are 1-based; 0 = not in the source. */
export interface ShaderDiagnostic {
    line: number;
    column: number;
    length: number;
    message: string;
    /** `naga`: the renderer's validation; `browser`: the GPU's own compile. */
    source: "naga" | "browser";
}

/** One member of the source's `struct Params`, as WGSL's uniform layout places it. */
export interface ShaderField {
    name: string;
    /** Byte offset in `Params`. */
    offset: number;
    /** 0 f32, 1 i32, 2 u32. */
    scalar: number;
    /** Components per element (1–4). */
    components: number;
    /** Elements (array length or matrix columns), `stride` bytes apart. */
    elements: number;
    stride: number;
    /** The WGSL type (`vec3<f32>`, `array<vec4<f32>, 4>`). */
    type: string;
}

export interface ShaderReport {
    ok: boolean;
    diagnostics: ShaderDiagnostic[];
    fields: ShaderField[];
    /** Size of `Params` in bytes. */
    size: number;
    /** What a 3D shader reads of its frame (`USES_*`). */
    uses?: number;
    /** The assembled module, for the browser to check: the author's code, after what of the renderer's runs it. */
    wgsl?: string;
}

/** The renderer's shader kinds (`KIND_*`). */
const KIND = { fill: 0, effect: 1, surface: 2, sky: 3, post: 4, texel: 5, element: 6, kernel: 7, draw: 8, volume: 9, air: 10, brush: 11, lighting: 12, light: 13, mask: 14, tone: 15 } as const satisfies Record<ShaderScope, number>;

function parse(json: string): ShaderReport {
    const r = JSON.parse(json) as ShaderReport;
    for (const d of r.diagnostics) d.source = "naga";
    return r;
}

/** A fill's or brush's source with its textures named, so each reads as `sample_<name>(uv)` (the renderer's packed form, `user_shader3d.rs` `unpack`). */
export function packFill(source: string, textures: readonly { name: string }[] | undefined): string {
    const names = (textures ?? []).map((t) => t.name).filter((n) => /^[a-z][a-zA-Z0-9]*$/.test(n));
    // Only a source that names one needs it: the others compile as they always have.
    if (!names.some((n) => n !== "texture" && new RegExp(`\\bsample_${n}\\b`).test(source))) return source;
    return packNamed(source, names.slice(0, 4));
}

/** `source` with textures `names` declared, in order. */
export function packNamed(source: string, names: readonly string[]): string {
    return `\u0001${names.map((n) => ["tex", n, "2d", "1"].join("\u001f")).join("\u001e")}\u0002${source}`;
}

/** Where an issue is in the text the shader's author gave, without what {@link packNamed} put before it. */
export function shaderPlace(packed: string, d: Pick<ShaderDiagnostic, "line" | "column"> | undefined): Pick<RenderIssue, "at"> {
    return d?.line ? { at: { source: packed.slice(packed.lastIndexOf("\u0002") + 1), line: d.line, column: d.column } } : {};
}

/** Validates a source with naga; needs the renderer's WASM loaded (`loadRendererWasm`). */
export function validateShader(scope: ShaderScope, source: string): ShaderReport {
    return parse(validate_shader(KIND[scope], source));
}

type Values = Record<string, number | readonly number[]>;

const one = new Float32Array(1), bitsOfOne = new Uint32Array(one.buffer);

/**
 * Named values as `Params` bytes (as u32 words, so integer bit patterns cross
 * intact). A field without a value reads as 0; a value with no field is ignored.
 */
export function packParams(fields: readonly ShaderField[], size: number, values: Values): Uint32Array {
    const words = new Uint32Array(Math.ceil(size / 4));
    for (const f of fields) {
        const v = values[f.name];
        if (v === undefined) continue;
        const flat = typeof v === "number" ? [v] : v.some(Array.isArray) ? v.flat(Infinity as 1) as number[] : v;
        for (let e = 0; e < f.elements; e++) {
            for (let c = 0; c < f.components; c++) {
                const x = flat[e * f.components + c];
                if (x === undefined) continue;
                const at = (f.offset + e * f.stride + c * 4) >> 2;
                if (at >= words.length) continue;
                if (f.scalar === 0) {
                    one[0] = x;
                    words[at] = bitsOfOne[0];
                } else if (f.scalar === 1) words[at] = Math.round(x);
                else words[at] = Math.max(0, Math.round(x));
            }
        }
    }
    return words;
}

export type ProgramState = "compiling" | "ready" | "failed";

export interface UserProgram {
    id: number;
    scope: ShaderScope;
    source: string;
    report: ShaderReport;
    state: ProgramState;
    /** The browser's own messages (`getCompilationInfo`), once compiled. */
    browser: ShaderDiagnostic[];
    /** Settles when the program is ready or has failed. */
    settled: Promise<void>;
    /** The renderer let go of it: what was defined with it is to be defined again. */
    dropped?: boolean;
    /** When it was last asked for, counted in askings. */
    used: number;
}

/** Max programs kept per device before the least recently used go. */
const MAX_PROGRAMS = 256;

/**
 * How long the browser may take to compile a program and its pipelines. A
 * compile that never settles would hold a frame, or an export, forever; one
 * that queues behind a scene's on a slow machine may well take many seconds.
 */
export const COMPILE_TIMEOUT_MS = 60_000;

function withinTimeout<T>(work: Promise<T>, what: string): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`the browser took over ${COMPILE_TIMEOUT_MS / 1000} s to ${what}`)), COMPILE_TIMEOUT_MS);
    });
    return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

/** One device's user programs, by scope and source. */
export class UserShaders {
    /** By source alone in each scope: a string made for the key would be hashed again at every asking. */
    private programs = new Map<ShaderScope, Map<string, UserProgram>>();
    private askings = 0;
    private nextId = 0;
    private stopped = false;

    constructor(private readonly r: Renderer) {}

    /** The program for `source`, added (and compiling) on first use. `checked`: what {@link checked} gave for it in this build. */
    program(scope: ShaderScope, source: string, checked?: Uint8Array): UserProgram {
        let those = this.programs.get(scope);
        if (!those) this.programs.set(scope, (those = new Map()));
        const known = those.get(source), used = this.askings++;
        if (known) {
            known.used = used;
            return known;
        }
        const id = this.nextId++;
        const report = parse(checked ? this.r.shader_add_checked(id, KIND[scope], source, checked) : this.r.shader_add(id, KIND[scope], source));
        const p: UserProgram = { id, scope, source, report, state: report.ok ? "compiling" : "failed", browser: [], settled: Promise.resolve(), used };
        if (report.ok) p.settled = this.compile(p);
        those.set(source, p);
        return p;
    }

    /** Those that are drawn with, longest unused first. */
    ready(): UserProgram[] {
        return this.byUse().filter((p) => p.state === "ready");
    }

    private byUse(): UserProgram[] {
        return [...this.programs.values()].flatMap((those) => [...those.values()]).sort((a, b) => a.used - b.used);
    }

    /** What naga found in `p`, which takes tens of milliseconds to find again. */
    checked(p: UserProgram): Uint8Array {
        return this.r.shader_checked(p.id);
    }

    /** Lets go of the programs over the limit, those used longest ago first; none `inUse`. */
    trim(inUse: ReadonlySet<UserProgram>): void {
        let over = -MAX_PROGRAMS;
        for (const those of this.programs.values()) over += those.size;
        if (over <= 0) return;
        for (const p of this.byUse()) {
            if (over <= 0) return;
            if (inUse.has(p) || p.state === "compiling") continue;
            over--;
            this.programs.get(p.scope)!.delete(p.source);
            p.dropped = true;
            this.r.shader_remove(p.id);
        }
    }

    /** The renderer is going: what is still compiling isn't for it any more. */
    stop(): void {
        this.stopped = true;
    }

    /**
     * The browser's compile of the module, then, in 2D, its pipelines, asynchronously
     * (`createRenderPipelineAsync`, descriptors mirroring gpu/pipelines.rs). The
     * renderer's own pipelines are created after, from the same descriptors,
     * which the browser serves from its cache. In 3D they depend on what draws
     * with it: the renderer has it at once, and asks for them with a scene's
     * others (`r3d/looks.ts`).
     */
    private async compile(p: UserProgram): Promise<void> {
        const device = this.r.gpu_device() as any;
        const wgsl = p.report.wgsl!;
        try {
            if (!device || !isFlat(p.scope)) this.r.shader_build(p.id);
            if (device) {
                const module = device.createShaderModule({ code: wgsl });
                const info = await withinTimeout<{ messages: any[] }>(module.getCompilationInfo(), "compile it");
                if (this.stopped) return;
                p.browser = browserDiagnostics(info.messages, wgsl);
                if (info.messages.some((m: { type: string }) => m.type === "error")) return this.fail(p);
                if (isFlat(p.scope)) {
                    const scope = p.scope, formats = this.r.shader_formats(KIND[scope]);
                    await withinTimeout(Promise.all(formats.map((f, k) => device.createRenderPipelineAsync(pipelineDesc(device, module, scope, f, scope === "brush" && k === formats.length - 1)))), "build its pipelines");
                    if (this.stopped) return;
                    this.r.shader_build(p.id);
                }
            }
            p.state = "ready";
        } catch (e) {
            if (this.stopped) return;
            p.browser.push({ line: 0, column: 0, length: 0, message: `error: ${String((e as Error)?.message ?? e)}`, source: "browser" });
            this.fail(p);
        }
    }

    private fail(p: UserProgram): void {
        p.state = "failed";
        this.r.shader_remove(p.id);
    }
}

/** `GPUCompilationMessage`s located in the author's code (after the marker line). */
function browserDiagnostics(messages: readonly any[], wgsl: string): ShaderDiagnostic[] {
    const marker = wgsl.indexOf("// ── the author's code ──\n");
    const userLine = marker < 0 ? 0 : wgsl.slice(0, marker).split("\n").length + 1;
    return messages.map((m) => {
        const line = m.lineNum >= userLine && userLine > 0 ? m.lineNum - userLine + 1 : 0;
        return { line, column: line ? m.linePos : 0, length: m.length ?? 0, message: `${m.type}: ${m.message}`, source: "browser" as const };
    });
}

const VIS = 3; // VERTEX | FRAGMENT

/**
 * gpu/pipelines.rs's bind group layouts for user pipelines, by group, one entry per
 * binding from 0 (a brush's are a fill's). `layout_parity_test.rs` holds them equal to its.
 */
export const USER_LAYOUTS = {
    fill: [
        ["uniform", "storage", "storage", "storage", "storage", "storage", "unfilterable-2d-array", "storage"],
        ["texture", "sampler"],
        ["uniform"],
        ["texture", "texture", "texture"],
    ],
    effect: [
        ["texture", "texture", "texture", "sampler", "sampler", "uniform", "texture"],
        ["uniform"],
    ],
} as const;

const ENTRY: Record<string, object> = {
    uniform: { buffer: { type: "uniform", hasDynamicOffset: true } },
    storage: { buffer: { type: "read-only-storage" } },
    texture: { texture: { sampleType: "float", viewDimension: "2d" } },
    sampler: { sampler: { type: "filtering" } },
    "unfilterable-2d-array": { texture: { sampleType: "unfilterable-float", viewDimension: "2d-array" } },
};

type FlatScope = "fill" | "effect" | "brush";
const isFlat = (scope: ShaderScope): scope is FlatScope => scope === "fill" || scope === "effect" || scope === "brush";
/** Entry points by 2D scope. */
const ENTRIES: Record<FlatScope, [vertex: string, fragment: string]> = {
    fill: ["ms_vs_quad", "ms_fs_prim"], effect: ["ms_vs_effect", "ms_fs_effect"], brush: ["ms_vs_ribbon", "ms_fs_ribbon"],
};

function layouts(device: any, scope: FlatScope): any[] {
    return USER_LAYOUTS[scope === "effect" ? "effect" : "fill"].map((group) => device.createBindGroupLayout({ entries: group.map((kind, binding) => ({ binding, visibility: VIS, ...ENTRY[kind] })) }));
}

/** `union`: a brush's last pipeline, which keeps the stronger of what overlaps (gpu/pipelines.rs `blend_state`). */
function pipelineDesc(device: any, module: any, scope: FlatScope, format: string, union: boolean): object {
    const mix = union ? { srcFactor: "one", dstFactor: "one", operation: "max" } : { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" };
    const [vertex, fragment] = ENTRIES[scope];
    return {
        layout: device.createPipelineLayout({ bindGroupLayouts: layouts(device, scope) }),
        vertex: { module, entryPoint: vertex, buffers: [] },
        primitive: { topology: "triangle-list", cullMode: "none" },
        multisample: { count: 1 },
        fragment: {
            module,
            entryPoint: fragment,
            targets: [{ format, ...(scope === "effect" ? {} : { blend: { color: mix, alpha: mix } }), writeMask: 0xf }],
        },
    };
}

/** Core's blend names → the effect header's `blend_mode` index (+1 on the wire; 0 = replace). */
export const EFFECT_BLEND: Record<string, number> = {
    normal: 0, multiply: 1, screen: 2, overlay: 3, darken: 4, lighten: 5, "color-dodge": 6, "color-burn": 7,
    "hard-light": 8, "soft-light": 9, difference: 10, exclusion: 11, hue: 12, saturation: 13, color: 14, luminosity: 15,
};
