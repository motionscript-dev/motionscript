import { lerpUniformRecord, type ShaderUniformRecord } from "@/attributes/shape/shaders/uniforms";
import { hasSource, shaderOptions, shaderSource3D, type ShaderOptions3D, type ShaderSource3D, type StageShader3D } from "./shader";
import type { Texture3D } from "./texture";

/** As the real thing: light, shadow, reflections and all a material says of them. */
export interface RealisticLighting3D {
    type: "realistic";
}

/** In flat bands, as a drawing is shaded. */
export interface ToonLighting3D {
    type: "toon";
    /** The bands, a picture from dark on its left to bright on its right. Unset is two. */
    ramp?: Texture3D;
}

/** Its own colour, whatever the light: a screen, an overlay, anything that is a light source itself. */
export interface UnlitLighting3D {
    type: "unlit";
}

/**
 * As its author wrote it, in WGSL. Each function the source has takes the place of a step, and what it has none for is as in
 * real light: shadows, layers, coats, sheen, glass and pictures among it.
 */
export interface ShaderLighting3D extends ShaderSource3D {
    type: "shader";
}

/** A {@link ShaderLighting3D} as a document may hold it. */
export type StageShaderLighting3D = StageShader3D & { type: "shader" };

/**
 * How surfaces answer light: a scene's (`Canvas3D({ lighting })`), and a material's own in place of it. A value like any
 * other in a document, which {@link Lighting} builds.
 */
export type LightingData3D = RealisticLighting3D | ToonLighting3D | UnlitLighting3D | ShaderLighting3D;

/** Builds a {@link LightingData3D}. */
export const Lighting = {
    realistic: (): RealisticLighting3D => ({ type: "realistic" }),
    /** `Lighting.toon({ ramp: BANDS })` */
    toon: (o?: Omit<ToonLighting3D, "type">): ToonLighting3D => ({ type: "toon", ...o }),
    unlit: (): UnlitLighting3D => ({ type: "unlit" }),
    /**
     * Written in WGSL, `vec3f` in linear light out of each: `fn respond(in: SurfaceIn, s: Surface, l: Light)` is what a surface
     * sends back of one light, `fn bounce(in: SurfaceIn, s: Surface, around: vec3f)` of the light from all around, and in place
     * of both `fn lighting(in: SurfaceIn, s: Surface, around: vec3f)` of all of it.
     *
     *   Lighting.shader(HATCHING, { uniforms: { spacing: s.spacing } })
     */
    shader: (source: string, o?: ShaderOptions3D): ShaderLighting3D => ({ type: "shader", ...shaderSource3D("Lighting.shader", source, o) }),
} as const;

/** What each kind takes besides its `type`. */
const FIELDS: { readonly [K in LightingData3D["type"]]: readonly string[] } = {
    realistic: [], toon: ["ramp"], unlit: [], shader: ["source", "language", "contract", "uniforms", "textures", "buffers", "shaderId"],
};
export const LIGHTING_TYPES = Object.keys(FIELDS) as readonly LightingData3D["type"][];

export const REALISTIC: RealisticLighting3D = Lighting.realistic();

const isKind = (type: unknown): type is LightingData3D["type"] => typeof type === "string" && Object.hasOwn(FIELDS, type);
const HOW = "write `Lighting.realistic()`, `Lighting.toon({ ramp })`, `Lighting.unlit()` or `Lighting.shader(SOURCE)`, in a document `{ type: \"toon\" }`";

/** What is wrong with `value` as a lighting, with what to write; `undefined` where nothing is. */
export function lightingIssue3D(value: unknown): string | undefined {
    if (value === undefined || value === null) return undefined;
    const type = typeof value === "object" && !Array.isArray(value) ? (value as { type?: unknown }).type : undefined;
    if (!isKind(type)) return `it is a lighting and its settings, not ${JSON.stringify(value)}: ${HOW}.`;
    const unknown = Object.keys(value).filter((key) => key !== "type" && (value as Record<string, unknown>)[key] !== undefined && !FIELDS[type].includes(key));
    if (unknown.length === 0) return type === "shader" ? shaderIssue(value as StageShaderLighting3D) : undefined;
    return `a ${type} lighting has no ${unknown.map((key) => `\`${key}\``).join(", ")}${FIELDS[type].length ? `, only ${FIELDS[type].map((key) => `\`${key}\``).join(", ")}` : ""}.`;
}

function shaderIssue(value: StageShaderLighting3D): string | undefined {
    if (!hasSource(value)) return "a shader lighting needs its WGSL `source`, a string.";
    try {
        built(value);
        return undefined;
    } catch (error) {
        return (error as Error).message;
    }
}

/** By what was written. */
const shaders = new WeakMap<object, ShaderLighting3D>();

function built(value: StageShaderLighting3D): ShaderLighting3D {
    let out = shaders.get(value);
    if (!out) shaders.set(value, (out = Lighting.shader(value.source, shaderOptions(value))));
    return out;
}

/** `value` if it is a lighting. */
export function lightingOf(value: unknown): LightingData3D | undefined {
    if (typeof value !== "object" || value === null) return undefined;
    const { type } = value as { type?: unknown };
    if (type === "shader") return shaderIssue(value as StageShaderLighting3D) === undefined ? built(value as StageShaderLighting3D) : undefined;
    return isKind(type) ? value as LightingData3D : undefined;
}

/** One program's uniforms blend; anything else changes at the end. */
export function lerpLighting3D<T extends LightingData3D | undefined>(from: T, to: T, t: number): T {
    if (t >= 1 || from === to) return to;
    if (from?.type !== "shader" || to?.type !== "shader" || from.source !== to.source) return from;
    return { ...to, uniforms: lerpUniformRecord((from.uniforms ?? {}) as ShaderUniformRecord, (to.uniforms ?? {}) as ShaderUniformRecord, t) };
}
