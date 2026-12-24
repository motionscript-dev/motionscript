import { lerpColor3D, resolveColor3D } from "@/attributes/render3d/orbit";
import type { Color, NormalizedColor } from "@/attributes/shape/fill/color/parser";
import type { Type } from "@/components/factory/api";
import { Types } from "@/components/factory/types";
import { hasSource, lerpStageShader, resolveStageShader, shaderOptions, type StageShader3D, type StageShaderResolved3D } from "@/components/modules/shader3d";
import { optionalColor, optionalNumber } from "@/components/modules/three-entries";
import { shaderSource3D } from "@/render3d/shader";
import { fogLengths3D, type FogData3D } from "@/render3d/scene-settings";
import { fitting3D } from "@/render3d/fits3d";
import { STAGE_FIELD_FITS, STAGE_FOG_FIELDS, STAGE_FOG_TYPES } from "./stage-kinds3d";

/**
 * A 3D stage's air as one entry. No `color` is the stage's background, since fog of another colour reads as a wall, and
 * how far off it begins follows how far off the camera is from what it looks at.
 */

/** Air that thickens from `near` metres away from the camera, unset what the camera looks at, to `far`, unset four times that. */
export interface DistanceFog3D {
    type: "distance";
    color?: Color;
    near?: number;
    far?: number;
}

/** Air that thickens with the square of the distance; `density` unset leaves two thirds of what the camera looks at. */
export interface ThickFog3D {
    type: "thick";
    color?: Color;
    density?: number;
}

/** Air written in WGSL, `fn medium(in: VolumeIn) -> Medium`, lit and shadowed: `steps` samples along each ray, `reach` units from the camera. */
export interface VolumeFog3D extends StageShader3D {
    type: "volume";
    steps?: number;
    reach?: number;
}

/** Clear air. */
export interface NoFog3D {
    type: "none";
}

export type StageFog3D = DistanceFog3D | ThickFog3D | VolumeFog3D | NoFog3D;
export type StageFogType3D = StageFog3D["type"];

export { STAGE_FOG_TYPES } from "./stage-kinds3d";

/** What each kind starts as; a length it leaves out follows the scene. */
export const STAGE_FOG_DEFAULTS: {
    readonly distance: Pick<DistanceFog3D, "type">;
    readonly thick: Pick<ThickFog3D, "type">;
    readonly volume: Required<Pick<VolumeFog3D, "type" | "steps">>;
    readonly none: NoFog3D;
} = {
    distance: { type: "distance" },
    thick: { type: "thick" },
    volume: { type: "volume", steps: 48 },
    none: { type: "none" },
};

export type StageFogResolved3D =
    | { type: "distance"; color?: NormalizedColor; near?: number; far?: number; amount?: number }
    | { type: "thick"; color?: NormalizedColor; density?: number; amount?: number }
    | (StageShaderResolved3D & { type: "volume"; steps: number; reach?: number })
    | NoFog3D;

/** A fog entry's value. */
export type FogEntryValue3D = StageFogResolved3D;

export function isStageFog(value: unknown): value is StageFog3D {
    return typeof value === "object" && value !== null && (STAGE_FOG_TYPES as readonly unknown[]).includes((value as { type?: unknown }).type);
}

function resolveFog(written: StageFog3D): StageFogResolved3D {
    const fog = fitting3D(STAGE_FIELD_FITS, written);
    if (fog.type === "volume") return { ...STAGE_FOG_DEFAULTS.volume, ...resolveStageShader(fog) };
    if (fog.type === "none") return fog;
    const color = fog.color === undefined ? {} : { color: resolveColor3D(fog.color) };
    return { ...STAGE_FOG_DEFAULTS[fog.type], ...fog, ...color } as StageFogResolved3D;
}

const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** What is left to the scene has no number to start from. */
const between = (a: number | undefined, b: number | undefined, t: number) => (a === undefined || b === undefined ? (t < 1 ? a : b) : mix(a, b, t));

/** One kind blends field by field, and air from or to none thins out; anything else swaps at the end. */
function lerpFog(from: FogEntryValue3D, to: FogEntryValue3D, t: number): FogEntryValue3D {
    if (t >= 1) return to;
    if (t <= 0) return from;
    if (from.type === "none" && (to.type === "thick" || to.type === "distance")) return { ...to, amount: t };
    if (to.type === "none" && (from.type === "thick" || from.type === "distance")) return { ...from, amount: 1 - t };
    if (from.type !== to.type) return from;
    if (from.type === "volume" && to.type === "volume") {
        return { ...lerpStageShader(from, to, t), steps: to.steps, reach: between(from.reach, to.reach, t) };
    }
    const a = from as Exclude<StageFogResolved3D, { type: "volume" | "none" }>;
    const b = to as Exclude<StageFogResolved3D, { type: "volume" | "none" }>;
    const color = a.color && b.color ? { color: lerpColor3D(a.color, b.color, t) } : t < 1 ? { color: a.color } : { color: b.color };
    if (a.type === "distance" && b.type === "distance") return { ...b, ...color, near: between(a.near, b.near, t), far: between(a.far, b.far, t) };
    if (a.type === "thick" && b.type === "thick") return { ...b, ...color, density: between(a.density, b.density, t) };
    return t < 1 ? from : to;
}

/** The `fog` entry: clear air by default. */
export function fogEntry(): Type<StageFog3D, FogEntryValue3D> {
    return Types.custom<StageFog3D, FogEntryValue3D>({ type: "none" }, {
        resolve: (value) => (isStageFog(value) ? resolveFog(value) : { type: "none" }),
        lerp: lerpFog,
        kind: "fog3d",
    });
}

const FIELDS: Readonly<Record<string, readonly string[]>> = STAGE_FOG_FIELDS;

/** The fog's own fields, each moving from where it stands. */
export const fogTo = {
    args: {
        color: optionalColor(),
        near: optionalNumber({ min: 0, step: 0.5 }),
        far: optionalNumber({ min: 0, step: 0.5 }),
        density: optionalNumber({ min: 0, step: 0.005 }),
    },
} as const;

/** `fog` with `fields` moved by `t`; fields its kind does not have stay. */
export function fogToFrame(fog: FogEntryValue3D, fields: Readonly<Record<string, unknown>>, t: number): FogEntryValue3D {
    if (fog.type === "none") return fog;
    const target: Record<string, unknown> = { ...fog };
    for (const [key, value] of Object.entries(fields)) {
        if (value !== undefined && FIELDS[fog.type].includes(key)) target[key] = value;
    }
    return lerpFog(fog, target as unknown as StageFogResolved3D, t);
}

/** The scene's fog, or `undefined` for clear air; `looks` is how far off what the camera looks at is. */
export function fogData(fog: FogEntryValue3D, looks: number): FogData3D | undefined {
    if (fog.type === "none") return undefined;
    const color = "color" in fog && fog.color ? { color: fog.color as Color } : {};
    if (fog.type !== "volume") {
        const { amount = 1 } = fog;
        const own = fogLengths3D(looks);
        if (fog.type === "thick") {
            const density = (fog.density ?? own.density) * amount;
            return density > 0 ? { ...color, density } : undefined;
        }
        return { ...color, near: (fog.near ?? own.near) / amount, far: (fog.far ?? own.far) / amount };
    }
    if (!hasSource(fog)) return undefined;
    return { shader: shaderSource3D("fog", fog.source, shaderOptions(fog)), steps: fog.steps, reach: fog.reach };
}
