import type { Fill } from "@/attributes/shape/fill/chain";
import { fillOps } from "@/attributes/shape/fill/registry";
import type { FillResolved } from "@/attributes/shape/fill/union";
import type { Type } from "@/components/factory/api";
import { Types } from "@/components/factory/types";
import { hasSource, lerpStageShader, resolveStageShader, shaderOptions, type StageShader3D, type StageShaderResolved3D } from "@/components/modules/shader3d";
import { optionalNumber } from "@/components/modules/three-entries";
import { shaderSource3D } from "@/render3d/shader";
import type { EnvironmentData3D } from "@/render3d/scene-settings";
import { lerpStudio3D, studioData3D, type StudioOptions3D } from "@/render3d/studio";
import { STAGE_ENVIRONMENT_TYPES } from "./stage-kinds3d";

/**
 * A 3D stage's surroundings as one entry: what lights it from every side, and may be seen behind it. A fill list is
 * the older form: an image fill's picture.
 */

/** What every kind says: the light it gives, its turn about the vertical axis in **degrees**, and whether (and how blurred) it shows behind the scene. */
interface EnvironmentCommon3D {
    intensity?: number;
    rotation?: number;
    background?: boolean;
    blur?: number;
}

/** A photo studio painted from panels of light: a named layout, or panels of its own. */
export interface StudioEnvironment3D extends EnvironmentCommon3D, StudioOptions3D {
    type: "studio";
}

/** A 360° panorama: `.hdr` or `.exr` for real light, or a plain picture. */
export interface ImageEnvironment3D extends EnvironmentCommon3D {
    type: "image";
    src?: string;
    /** Makes the picture's sun a light of its own, which casts shadows. */
    sun?: boolean;
}

/** A sky written in WGSL, `fn sky(dir: vec3f) -> vec3f`. */
export interface ShaderEnvironment3D extends EnvironmentCommon3D, StageShader3D {
    type: "shader";
}

export type StageEnvironment3D = StudioEnvironment3D | ImageEnvironment3D | ShaderEnvironment3D;
export type StageEnvironmentType3D = StageEnvironment3D["type"];

export { STAGE_ENVIRONMENT_TYPES } from "./stage-kinds3d";

/** What every environment starts as. */
export const STAGE_ENVIRONMENT_DEFAULTS: Readonly<Required<EnvironmentCommon3D>> = { intensity: 1, rotation: 0, background: false, blur: 0 };

type ResolvedCommon = Required<EnvironmentCommon3D>;
export type StageEnvironmentResolved3D =
    | (ResolvedCommon & StudioOptions3D & { type: "studio" })
    | (ResolvedCommon & { type: "image"; src?: string; sun?: boolean })
    | (ResolvedCommon & StageShaderResolved3D & { type: "shader" });

/** One environment giving way to another: only a tween's value, never written. */
interface EnvironmentBlend3D {
    type: "blend";
    from: StageEnvironmentResolved3D;
    to: StageEnvironmentResolved3D;
    amount: number;
}

/** An environment entry's value: the older fill list, one kind of surroundings, or two as one becomes the other. */
export type EnvironmentEntryValue3D = FillResolved[] | StageEnvironmentResolved3D | EnvironmentBlend3D;

export function isStageEnvironment(value: unknown): value is StageEnvironment3D {
    return typeof value === "object" && value !== null && (STAGE_ENVIRONMENT_TYPES as readonly unknown[]).includes((value as { type?: unknown }).type);
}

/** A tween's value comes back through `resolve`. */
function isBlend(value: unknown): value is EnvironmentBlend3D {
    return typeof value === "object" && value !== null && (value as { type?: unknown }).type === "blend";
}

export function resolveEnvironment(value: StageEnvironment3D | EnvironmentBlend3D): StageEnvironmentResolved3D | EnvironmentBlend3D {
    if (value.type === "blend") return value;
    const own = value.type === "shader" ? resolveStageShader(value) : value;
    return { ...STAGE_ENVIRONMENT_DEFAULTS, ...own } as StageEnvironmentResolved3D;
}

const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** `from` on its way to `to` where one map can show it: the same source, a sky's uniforms, or a studio's panels moving. */
function lerpSource(from: StageEnvironmentResolved3D, to: StageEnvironmentResolved3D, t: number): StageEnvironmentResolved3D | null {
    if (from.type === "studio" && to.type === "studio") {
        // Two layouts' panels have nothing to do with each other: those cross over.
        if (from.layout !== to.layout && !(from.panels && to.panels)) return null;
        if (![from, to].some((s) => s.panels ?? s.floor ?? s.backdrop)) return to;
        const studio = lerpStudio3D(studioData3D(from), studioData3D(to), t);
        return studio && { ...to, ...studio };
    }
    if (from.type === "image" && to.type === "image") return from.src === to.src && (from.sun ?? false) === (to.sun ?? false) ? to : null;
    if (from.type === "shader" && to.type === "shader") return from.source === to.source ? lerpStageShader(from, to, t) : null;
    return null;
}

/** Light, turn and blur blend; two sources cross over, and one from or to none dims. */
export function lerpEnvironment(from: EnvironmentEntryValue3D, to: EnvironmentEntryValue3D, t: number): EnvironmentEntryValue3D {
    if (Array.isArray(from) && Array.isArray(to)) return fillOps.lerp(from, to, t);
    if (Array.isArray(from)) return from.length === 0 && !Array.isArray(to) ? dimmed(to, t) : t < 1 ? from : to;
    if (Array.isArray(to)) return to.length === 0 && t < 1 ? dimmed(from, 1 - t) : t < 1 ? from : to;
    if (t <= 0) return from;
    if (t >= 1) return to;
    // A change cut off by another goes on from whichever it was nearer to.
    const a = settled(from), b = settled(to);
    const source = lerpSource(a, b, t);
    if (!source) return { type: "blend", from: a, to: b, amount: t };
    return {
        ...source,
        intensity: mix(a.intensity, b.intensity, t),
        rotation: mix(a.rotation, b.rotation, t),
        blur: mix(a.blur, b.blur, t),
        background: a.background,
    };
}

function settled(value: StageEnvironmentResolved3D | EnvironmentBlend3D): StageEnvironmentResolved3D {
    return value.type !== "blend" ? value : value.amount < 0.5 ? value.from : value.to;
}

function dimmed(value: StageEnvironmentResolved3D | EnvironmentBlend3D, by: number): StageEnvironmentResolved3D | EnvironmentBlend3D {
    return value.type === "blend" ? { ...value, from: dimmed(value.from, by) as StageEnvironmentResolved3D, to: dimmed(value.to, by) as StageEnvironmentResolved3D } : { ...value, intensity: value.intensity * by };
}

/** The `environment` entry: none by default. */
export function environmentEntry(): Type<Fill | StageEnvironment3D, EnvironmentEntryValue3D> {
    return Types.custom<Fill | StageEnvironment3D, EnvironmentEntryValue3D>([] as unknown as Fill, {
        resolve: (value) => (isStageEnvironment(value) || isBlend(value) ? resolveEnvironment(value) : fillOps.resolve(value as Fill)),
        lerp: lerpEnvironment,
        kind: "environment3d",
    });
}

/** The environment's light, turn and blur, each moving from where it stands. */
export const environmentTo = {
    args: {
        intensity: optionalNumber({ min: 0, step: 0.05 }),
        rotation: optionalNumber({ step: 1, unit: "°" }),
        blur: optionalNumber({ min: 0, max: 1, step: 0.01 }),
    },
} as const;

/** `environment` with `fields` moved by `t`; a fill list stays. */
export function environmentToFrame(environment: EnvironmentEntryValue3D, fields: Readonly<Record<string, unknown>>, t: number): FillResolved[] | StageEnvironmentResolved3D {
    if (Array.isArray(environment)) return environment;
    const given = Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
    const moved = (of: StageEnvironmentResolved3D) => lerpEnvironment(of, { ...of, ...given } as StageEnvironmentResolved3D, t) as StageEnvironmentResolved3D;
    if (environment.type !== "blend") return moved(environment);
    // What a frame of a command holds is typed as what a document may; `resolve` lets a blend through.
    return { ...environment, from: moved(environment.from), to: moved(environment.to) } as unknown as StageEnvironmentResolved3D;
}

/** The scene's environment, or `undefined` for none. */
export function environmentData(environment: EnvironmentEntryValue3D | undefined): EnvironmentData3D | undefined {
    if (environment === undefined) return undefined;
    if (Array.isArray(environment)) {
        const picture = environment.find((layer) => (layer as { type?: string } | null)?.type === "image") as { src?: string } | undefined;
        return picture?.src ? { src: picture.src } : undefined;
    }
    if (environment.type === "blend") {
        const { from, to, amount } = environment;
        const [a, b] = [environmentData(from), environmentData(to)];
        if (!a || !b) return environmentData(a ? { ...from, intensity: from.intensity * (1 - amount) } : { ...to, intensity: to.intensity * amount });
        return { ...b, background: from.background, blur: mix(from.blur, to.blur, amount), blend: { from: a, amount } };
    }
    const { intensity, rotation, background, blur } = environment;
    const common: EnvironmentData3D = { intensity, background, blur, ...(rotation ? { rotation: [0, rotation, 0] as const } : {}) };
    if (environment.type === "studio") return { studio: studioData3D(environment), ...common };
    if (environment.type === "image") return environment.src ? { src: environment.src, ...(environment.sun ? { sun: true } : {}), ...common } : undefined;
    return hasSource(environment) ? { shader: shaderSource3D("environment", environment.source, shaderOptions(environment)), ...common } : undefined;
}
