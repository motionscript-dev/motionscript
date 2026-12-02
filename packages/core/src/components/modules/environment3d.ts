import type { Fill } from "@/attributes/shape/fill/chain";
import { fillOps } from "@/attributes/shape/fill/registry";
import type { FillResolved } from "@/attributes/shape/fill/union";
import type { Type } from "@/components/factory/api";
import { Types } from "@/components/factory/types";
import { hasSource, lerpStageShader, resolveStageShader, shaderOptions, type StageShader3D, type StageShaderResolved3D } from "@/components/modules/shader3d";
import { optionalNumber } from "@/components/modules/three-entries";
import { shaderSource3D } from "@/render3d/shader";
import type { EnvironmentData3D } from "@/render3d/scene-settings";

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

/** The generated studio interior. */
export interface StudioEnvironment3D extends EnvironmentCommon3D {
    type: "studio";
}

/** A 360° panorama: `.hdr` or `.exr` for real light, or a plain picture. */
export interface ImageEnvironment3D extends EnvironmentCommon3D {
    type: "image";
    src?: string;
}

/** A sky written in WGSL, `fn sky(dir: vec3f) -> vec3f`. */
export interface ShaderEnvironment3D extends EnvironmentCommon3D, StageShader3D {
    type: "shader";
}

export type StageEnvironment3D = StudioEnvironment3D | ImageEnvironment3D | ShaderEnvironment3D;
export type StageEnvironmentType3D = StageEnvironment3D["type"];

/** The kinds a stage's environment can be, in the order a host offers them. */
export const STAGE_ENVIRONMENT_TYPES: readonly StageEnvironmentType3D[] = ["studio", "image", "shader"];

/** What every environment starts as. */
export const STAGE_ENVIRONMENT_DEFAULTS: Readonly<Required<EnvironmentCommon3D>> = { intensity: 1, rotation: 0, background: false, blur: 0 };

type ResolvedCommon = Required<EnvironmentCommon3D>;
export type StageEnvironmentResolved3D =
    | (ResolvedCommon & { type: "studio" })
    | (ResolvedCommon & { type: "image"; src?: string })
    | (ResolvedCommon & StageShaderResolved3D & { type: "shader" });

/** An environment entry's value: the older fill list, or one kind of surroundings. */
export type EnvironmentEntryValue3D = FillResolved[] | StageEnvironmentResolved3D;

export function isStageEnvironment(value: unknown): value is StageEnvironment3D {
    return typeof value === "object" && value !== null && (STAGE_ENVIRONMENT_TYPES as readonly unknown[]).includes((value as { type?: unknown }).type);
}

function resolveEnvironment(value: StageEnvironment3D): StageEnvironmentResolved3D {
    const own = value.type === "shader" ? resolveStageShader(value) : value;
    return { ...STAGE_ENVIRONMENT_DEFAULTS, ...own } as StageEnvironmentResolved3D;
}

const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** One source's light, turn and blur blend, and a sky's uniforms; one from or to none dims. Two sources swap at the end. */
function lerpEnvironment(from: EnvironmentEntryValue3D, to: EnvironmentEntryValue3D, t: number): EnvironmentEntryValue3D {
    if (Array.isArray(from) && Array.isArray(to)) return fillOps.lerp(from, to, t);
    if (Array.isArray(from)) return from.length === 0 && !Array.isArray(to) ? { ...to, intensity: to.intensity * t } : t < 1 ? from : to;
    if (Array.isArray(to)) return to.length === 0 && t < 1 ? { ...from, intensity: from.intensity * (1 - t) } : t < 1 ? from : to;
    if (from.type !== to.type || (from.type === "image" && to.type === "image" && from.src !== to.src)) return t < 1 ? from : to;
    const common = {
        intensity: mix(from.intensity, to.intensity, t),
        rotation: mix(from.rotation, to.rotation, t),
        blur: mix(from.blur, to.blur, t),
        background: t < 1 ? from.background : to.background,
    };
    if (from.type === "shader" && to.type === "shader") return { ...lerpStageShader(from, to, t), ...common };
    return { ...to, ...common };
}

/** The `environment` entry: none by default. */
export function environmentEntry(): Type<Fill | StageEnvironment3D, EnvironmentEntryValue3D> {
    return Types.custom<Fill | StageEnvironment3D, EnvironmentEntryValue3D>([] as unknown as Fill, {
        resolve: (value) => (isStageEnvironment(value) ? resolveEnvironment(value) : fillOps.resolve(value as Fill)),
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
export function environmentToFrame(environment: EnvironmentEntryValue3D, fields: Readonly<Record<string, unknown>>, t: number): EnvironmentEntryValue3D {
    if (Array.isArray(environment)) return environment;
    const given = Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
    return lerpEnvironment(environment, { ...environment, ...given } as StageEnvironmentResolved3D, t);
}

/** The scene's environment, or `undefined` for none. */
export function environmentData(environment: EnvironmentEntryValue3D | undefined): EnvironmentData3D | undefined {
    if (environment === undefined) return undefined;
    if (Array.isArray(environment)) {
        const picture = environment.find((layer) => (layer as { type?: string } | null)?.type === "image") as { src?: string } | undefined;
        return picture?.src ? { src: picture.src } : undefined;
    }
    const { intensity, rotation, background, blur } = environment;
    const common: EnvironmentData3D = { intensity, background, blur, ...(rotation ? { rotation: [0, rotation, 0] as const } : {}) };
    if (environment.type === "studio") return { preset: "studio", ...common };
    if (environment.type === "image") return environment.src ? { src: environment.src, ...common } : undefined;
    return hasSource(environment) ? { shader: shaderSource3D("environment", environment.source, shaderOptions(environment)), ...common } : undefined;
}
