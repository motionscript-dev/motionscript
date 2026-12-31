import { WGSL_CONTRACT } from "@/attributes/shape/shaders/language";
import type { ShaderTexture } from "@/attributes/shape/fill/implementations/shader";
import { lerpUniformRecord, normalizeUniforms, type ShaderUniform, type ShaderUniformRecord } from "@/attributes/shape/shaders/uniforms";
import type { GpuBufferRef3D, GpuTextureRef3D } from "./gpu";
import type { Texture3D } from "./texture";

/** Uniform values by the name `struct Params` gives them, as a 2D shader takes them; a boolean is 1 or 0. */
export type ShaderUniforms3D = Readonly<Record<string, number | boolean | readonly number[]>>;

/** What a WGSL shader reads. Each name becomes WGSL names: a uniform `u.<name>`, a texture `sample_<name>(uv)`, a buffer the array `<name>[i]`. */
export interface ShaderInputs3D {
    uniforms?: ShaderUniforms3D;
    /** At most 8. */
    textures?: Readonly<Record<string, Texture3D | GpuTextureRef3D>>;
    /** At most 7. */
    buffers?: Readonly<Record<string, GpuBufferRef3D>>;
}

/** {@link ShaderInputs3D} as a builder takes it: `uniforms` may be a component's whole state (`{ ...s }`), of which the shader gets what it can read. */
export interface ShaderOptions3D extends Omit<ShaderInputs3D, "uniforms"> {
    uniforms?: Readonly<Record<string, unknown>>;
}

/** A WGSL shader as every 3D descriptor carries it. The source is the program's identity: hoist it, and put what changes in a uniform. */
export interface ShaderSource3D extends ShaderInputs3D {
    source: string;
    language: "wgsl";
    /** The WGSL contract it is written against (`WGSL_CONTRACT`). */
    contract: 1;
}

/**
 * A WGSL program as a document holds it, in the shape a shader fill has: the source, its uniforms, the images it
 * samples, as a list or by name, and the library row it came from (carried, never read). What a builder made is one too.
 */
export interface StageShader3D {
    source: string;
    uniforms?: ShaderUniformRecord | readonly ShaderUniform[] | ShaderUniforms3D;
    textures?: readonly ShaderTexture[] | ShaderInputs3D["textures"];
    buffers?: ShaderInputs3D["buffers"];
    shaderId?: string;
}

/** What a 3D builder takes beside the source. */
export function shaderOptions(shader: StageShader3D): ShaderOptions3D {
    const { textures, buffers } = shader;
    const images = Array.isArray(textures)
        ? Object.fromEntries((textures as readonly ShaderTexture[]).filter(({ name, src }) => name && src).map(({ name, src }) => [name, src]))
        : (textures as ShaderInputs3D["textures"]) ?? {};
    return {
        uniforms: normalizeUniforms((shader.uniforms ?? {}) as ShaderUniformRecord),
        ...(Object.keys(images).length > 0 && { textures: images }),
        ...(buffers && { buffers }),
    };
}

export function hasSource(shader: { readonly source?: unknown }): boolean {
    return typeof shader.source === "string" && shader.source.trim() !== "";
}

/** What a script in a document carries besides what it is a script of. */
export const SCRIPT_FIELDS: readonly string[] = ["source", "language", "contract", "uniforms", "textures", "buffers", "shaderId"];

/** By what was written: a stage asks every frame. */
const built = new WeakMap<object, ShaderSource3D | string>();

/** What `value` holds as `where` would have made it, or what is wrong with it. */
export function script3D(where: string, value: StageShader3D): ShaderSource3D | string {
    let out = built.get(value);
    if (out === undefined) {
        try {
            out = hasSource(value) ? shaderSource3D(where, value.source, shaderOptions(value)) : `${where} needs its WGSL \`source\`, a string.`;
        } catch (error) {
            out = (error as Error).message;
        }
        built.set(value, out);
    }
    return out;
}

/** One program's uniforms blend; anything else changes at the end. */
export function lerpScript3D<T extends ShaderSource3D>(from: T, to: T, t: number): T {
    if (t >= 1 || from.source !== to.source) return t >= 1 ? to : from;
    return { ...to, uniforms: lerpUniformRecord((from.uniforms ?? {}) as ShaderUniformRecord, (to.uniforms ?? {}) as ShaderUniformRecord, t) };
}

/** Bindings a shader may name of each kind: what one WebGPU stage is guaranteed. */
const MAX_SHADER_RESOURCES_3D = 8;
/** Buffers a drawn shader may name: the stage's eighth holds the order sorted particles are drawn in. */
const MAX_SHADER_BUFFERS_3D = 7;

const NAME = /^[a-z][a-zA-Z0-9]*$/;
/** Names already checked: every mesh of every frame names its uniforms. */
const good = new Set<string>();

/** Throws unless `name` can become WGSL names. */
function assertShaderName(where: string, kind: string, name: string): void {
    if (good.has(name)) return;
    if (NAME.test(name)) return void good.add(name);
    throw new TypeError(
        `${where}: ${kind} "${name}" is not a name a shader can read. Start it with a lowercase letter and use letters and digits only.`,
    );
}

/**
 * The uniforms a descriptor carries: numbers and lists of numbers, a boolean as 1 or 0. A value of any other kind is
 * reported when a source names it and left out either way, so `{ ...s }` hands over a component's whole state.
 */
export function shaderUniforms3D(where: string, uniforms: Readonly<Record<string, unknown>> | undefined, sources: readonly string[]): ShaderUniformRecord | undefined {
    if (uniforms === undefined) return undefined;
    const given: Record<string, unknown> = {};
    for (const name of Object.keys(uniforms)) {
        const value = uniforms[name];
        if (value === undefined) continue;
        if (typeof value === "boolean") given[name] = value ? 1 : 0;
        else if (typeof value === "number" || Array.isArray(value) || names(sources, name)) given[name] = value;
        else continue;
        assertShaderName(where, "uniform", name);
    }
    return normalizeUniforms(given as ShaderUniformRecord);
}

/** Whether any source has `name` as a word. */
function names(sources: readonly string[], name: string): boolean {
    if (!NAME.test(name)) return false;
    const word = new RegExp(`\\b${name}\\b`);
    return sources.some((source) => word.test(source));
}

/** `bag` without what is unset, checked: its names, and how many there are. */
export function shaderResources3D<T>(where: string, kind: string, bag: Readonly<Record<string, T>> | undefined, most = MAX_SHADER_RESOURCES_3D): Readonly<Record<string, T>> | undefined {
    if (bag === undefined) return undefined;
    const out: Record<string, T> = {};
    for (const name of Object.keys(bag)) {
        if (bag[name] === undefined) continue;
        assertShaderName(where, kind, name);
        out[name] = bag[name];
    }
    assertResourceCount(where, kind, Object.keys(out).length, most);
    return out;
}

export function assertResourceCount(where: string, kind: string, count: number, most = MAX_SHADER_RESOURCES_3D): void {
    if (count <= most) return;
    throw new TypeError(`${where} names ${count} ${kind}s; a shader reads at most ${most}.`);
}

/** `source` and what it reads, checked: the fields a shader descriptor spreads in. */
export function shaderSource3D(where: string, source: string, inputs: ShaderOptions3D | undefined): ShaderSource3D {
    assertSource(where, source);
    const uniforms = shaderUniforms3D(where, inputs?.uniforms, [source]);
    const textures = shaderResources3D(where, "texture", inputs?.textures);
    const buffers = shaderResources3D(where, "buffer", inputs?.buffers, MAX_SHADER_BUFFERS_3D);
    return {
        source,
        language: "wgsl",
        contract: WGSL_CONTRACT,
        ...(uniforms && { uniforms }),
        ...(textures && { textures }),
        ...(buffers && { buffers }),
    };
}

/** Whether a post pass anywhere asks how far things moved: until one does, no frame is looked through for it. */
let motionAsked = false;
export const motionAsked3D = () => motionAsked;

const asking = new Map<string, boolean>();

/** Whether one of `passes` reads `in.motion` or `scene_motion(uv)`, as the renderer finds it. */
export function readsMotion3D(passes: readonly { readonly type: string; readonly source?: string }[]): boolean {
    return passes.some(({ type, source }) => {
        if (type !== "shader" || typeof source !== "string") return false;
        let asks = asking.get(source);
        if (asks === undefined) {
            const code = source.replace(/\/\/.*|\/\*[^]*?\*\//g, " ");
            asks = /\bscene_motion\b/.test(code) || [...code.matchAll(/(\w*)\s*\.\s*motion\b/g)].some(([, of]) => of !== "u");
            asking.set(source, asks);
            motionAsked ||= asks;
        }
        return asks;
    });
}

export function assertSource(where: string, source: unknown): asserts source is string {
    if (typeof source === "string" && source.trim() !== "") return;
    throw new TypeError(`${where} needs its WGSL source, a string.`);
}
