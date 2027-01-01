import type { ShaderCode } from "@/attributes/shape/shaders/source";
import { lerpScript3D, SCRIPT_FIELDS, script3D, shaderSource3D, type ShaderOptions3D, type ShaderSource3D, type StageShader3D } from "./shader";

/** The renderer's own curves. */
const CURVES = ["neutral", "agx", "aces", "reinhard", "cineon", "linear"] as const;
export type ToneType3D = (typeof CURVES)[number];
export const TONE_TYPES = [...CURVES, "shader"] as const;

/** One of the renderer's curves. */
export interface CurveTone3D {
    type: ToneType3D;
}

/** A curve as its author wrote it, in WGSL. */
export interface ShaderTone3D extends ShaderSource3D {
    type: "shader";
}

/** A {@link ShaderTone3D} as a document may hold it. */
export type StageShaderTone3D = StageShader3D & { type: "shader" };

/** How light brighter than a screen is brought onto one. A value like any other in a document, which {@link Tone} builds. */
export type ToneData3D = CurveTone3D | ShaderTone3D;

/** Builds a {@link ToneData3D}. No tone mapping at all, light as it is, is `null`. */
export const Tone = {
    /** Keeps colours as they are written, and lets only what is near white and over it fade to white: what a scene has that says none. */
    neutral: (): CurveTone3D => ({ type: "neutral" }),
    /** Softer and paler all through, as film is. */
    agx: (): CurveTone3D => ({ type: "agx" }),
    /** More contrast and stronger colours. */
    aces: (): CurveTone3D => ({ type: "aces" }),
    reinhard: (): CurveTone3D => ({ type: "reinhard" }),
    cineon: (): CurveTone3D => ({ type: "cineon" }),
    /** Exposure only: what is brighter than the screen is cut off. */
    linear: (): CurveTone3D => ({ type: "linear" }),
    /**
     * Written in WGSL: `fn tone(in: ToneIn) -> vec3f`, from the scene's light to the screen's, both linear, 1 the white of the page.
     * `new_tone(in)` is what a stage without a curve of its own has.
     *
     *   Tone.shader(TWO_INKS, { uniforms: { ink: s.ink } })
     */
    shader: (source: ShaderCode, o?: ShaderOptions3D): ShaderTone3D => ({ type: "shader", ...shaderSource3D("Tone.shader", source, o) }),
} as const;

/** By what was written. */
const shaders = new WeakMap<object, ShaderTone3D>();

/** `value` if it is a tone mapping, `null` as it is. */
export function toneOf(value: unknown): ToneData3D | null | undefined {
    if (value === null) return null;
    if (typeof value !== "object" || !(TONE_TYPES as readonly unknown[]).includes((value as { type?: unknown }).type)) return undefined;
    if ((value as ToneData3D).type !== "shader") return value as CurveTone3D;
    const made = script3D("Tone.shader", value as StageShaderTone3D);
    if (typeof made === "string") return undefined;
    let out = shaders.get(value);
    if (!out) shaders.set(value, (out = { type: "shader", ...made }));
    return out;
}

/** What is wrong with `value` as a tone mapping, with what to write; `undefined` where nothing is. */
export function toneIssue3D(value: unknown): string | undefined {
    if (value === undefined || value === null) return undefined;
    const shader = (value as { type?: unknown }).type === "shader", made = shader ? script3D("Tone.shader", value as StageShaderTone3D) : undefined;
    if (typeof made === "string") return made;
    if (toneOf(value) === undefined) {
        return `it is a tone mapping, not ${JSON.stringify(value)}: write \`Tone.agx()\`, in a document \`{ type: "agx" }\`, of ${TONE_TYPES.join(", ")}, or null for light as it is.`;
    }
    const unknown = Object.keys(value).filter((key) => key !== "type" && !(shader && SCRIPT_FIELDS.includes(key)));
    return unknown.length === 0 ? undefined : `a tone mapping has no ${unknown.map((key) => `\`${key}\``).join(", ")}: how bright it all is is the stage's \`exposure\`.`;
}

/** Two of one source blend; anything else changes at the end. */
export function lerpTone3D<T extends ToneData3D | null | undefined>(from: T, to: T, t: number): T {
    if (t >= 1 || from === to) return to;
    return from?.type === "shader" && to?.type === "shader" ? lerpScript3D(from, to, t) as T : from;
}
