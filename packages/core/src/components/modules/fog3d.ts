import { lerpColor3D, resolveColor3D } from "@/attributes/render3d/orbit";
import type { Fill } from "@/attributes/shape/fill/chain";
import type { Color, NormalizedColor } from "@/attributes/shape/fill/color/parser";
import { fillOps } from "@/attributes/shape/fill/registry";
import type { FillResolved } from "@/attributes/shape/fill/union";
import type { Type } from "@/components/factory/api";
import { Types } from "@/components/factory/types";
import { hasSource, lerpStageShader, resolveStageShader, shaderOptions, type StageShader3D, type StageShaderResolved3D } from "@/components/modules/shader3d";
import { optionalColor, optionalNumber } from "@/components/modules/three-entries";
import { shaderSource3D } from "@/render3d/shader";
import type { FogData3D } from "@/render3d/scene-settings";

/**
 * A 3D stage's air as one entry. A fill list is the older form: its first solid colour, thickening from the stage's
 * `fogNear` to `fogFar`. No `color` is the stage's background, since fog of another colour reads as a wall.
 */

/** Air that thickens from `near` to `far` away from the camera. */
export interface DistanceFog3D {
    type: "distance";
    color?: Color;
    near?: number;
    far?: number;
}

/** Air that thickens with the square of the distance. */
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

export type StageFog3D = DistanceFog3D | ThickFog3D | VolumeFog3D;
export type StageFogType3D = StageFog3D["type"];

/** The kinds a stage's fog can be, in the order a host offers them. */
export const STAGE_FOG_TYPES: readonly StageFogType3D[] = ["distance", "thick", "volume"];

/** What each kind starts as. */
export const STAGE_FOG_DEFAULTS: {
    readonly distance: Required<Omit<DistanceFog3D, "color">>;
    readonly thick: Required<Omit<ThickFog3D, "color">>;
    readonly volume: Required<Pick<VolumeFog3D, "type" | "steps" | "reach">>;
} = {
    distance: { type: "distance", near: 8, far: 30 },
    thick: { type: "thick", density: 0.05 },
    volume: { type: "volume", steps: 48, reach: 200 },
};

export type StageFogResolved3D =
    | { type: "distance"; color?: NormalizedColor; near: number; far: number }
    | { type: "thick"; color?: NormalizedColor; density: number }
    | (StageShaderResolved3D & { type: "volume"; steps: number; reach: number });

/** A fog entry's value: the older fill list, or one kind of air. */
export type FogEntryValue3D = FillResolved[] | StageFogResolved3D;

export function isStageFog(value: unknown): value is StageFog3D {
    return typeof value === "object" && value !== null && (STAGE_FOG_TYPES as readonly unknown[]).includes((value as { type?: unknown }).type);
}

function resolveFog(fog: StageFog3D): StageFogResolved3D {
    if (fog.type === "volume") return { ...STAGE_FOG_DEFAULTS.volume, ...resolveStageShader(fog) };
    const color = fog.color === undefined || fog.color === null ? {} : { color: resolveColor3D(fog.color) };
    return { ...STAGE_FOG_DEFAULTS[fog.type], ...fog, ...color } as StageFogResolved3D;
}

const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** One kind blends field by field, and thick air from or to none thins out; anything else swaps at the end. */
function lerpFog(from: FogEntryValue3D, to: FogEntryValue3D, t: number): FogEntryValue3D {
    if (Array.isArray(from) && Array.isArray(to)) return fillOps.lerp(from, to, t);
    if (Array.isArray(from)) return !Array.isArray(to) && to.type === "thick" && from.length === 0 ? { ...to, density: to.density * t } : t < 1 ? from : to;
    if (Array.isArray(to)) return from.type === "thick" && to.length === 0 && t < 1 ? { ...from, density: from.density * (1 - t) } : t < 1 ? from : to;
    if (from.type !== to.type) return t < 1 ? from : to;
    if (from.type === "volume" && to.type === "volume") {
        return { ...lerpStageShader(from, to, t), steps: to.steps, reach: mix(from.reach, to.reach, t) };
    }
    const a = from as Exclude<StageFogResolved3D, { type: "volume" }>;
    const b = to as Exclude<StageFogResolved3D, { type: "volume" }>;
    const color = a.color && b.color ? { color: lerpColor3D(a.color, b.color, t) } : t < 1 ? { color: a.color } : { color: b.color };
    if (a.type === "distance" && b.type === "distance") return { ...b, ...color, near: mix(a.near, b.near, t), far: mix(a.far, b.far, t) };
    if (a.type === "thick" && b.type === "thick") return { ...b, ...color, density: mix(a.density, b.density, t) };
    return t < 1 ? from : to;
}

/** The `fog` entry: clear air by default. */
export function fogEntry(): Type<Fill | StageFog3D, FogEntryValue3D> {
    return Types.custom<Fill | StageFog3D, FogEntryValue3D>([] as unknown as Fill, {
        resolve: (value) => (isStageFog(value) ? resolveFog(value) : fillOps.resolve(value as Fill)),
        lerp: lerpFog,
        kind: "fog3d",
    });
}

/** The fog's own fields, each moving from where it stands. */
export const fogTo = {
    args: {
        color: optionalColor(),
        near: optionalNumber({ min: 0, step: 0.5 }),
        far: optionalNumber({ min: 0, step: 0.5 }),
        density: optionalNumber({ min: 0, step: 0.005 }),
    },
} as const;

/** `fog` with `fields` moved by `t`; fields its kind does not have, and a fill list, stay. */
export function fogToFrame(fog: FogEntryValue3D, fields: Readonly<Record<string, unknown>>, t: number): FogEntryValue3D {
    if (Array.isArray(fog)) return fog;
    const target: Record<string, unknown> = { ...fog };
    for (const [key, value] of Object.entries(fields)) {
        if (value !== undefined && (key in fog || (key === "color" && fog.type !== "volume"))) target[key] = value;
    }
    return lerpFog(fog, target as unknown as StageFogResolved3D, t);
}

/** The scene's fog, or `undefined` for clear air: a fill list's first solid colour between `near` and `far`. */
export function fogData(fog: FogEntryValue3D, near: number, far: number): FogData3D | undefined {
    if (Array.isArray(fog)) {
        const air = fog.find((layer) => (layer as { type?: string } | null)?.type === "solid") as { color: Color } | undefined;
        return air && { color: air.color, near, far };
    }
    const color = "color" in fog && fog.color ? { color: fog.color as Color } : {};
    if (fog.type === "distance") return { ...color, near: fog.near, far: fog.far };
    if (fog.type === "thick") return fog.density > 0 ? { ...color, density: fog.density } : undefined;
    if (!hasSource(fog)) return undefined;
    return { shader: shaderSource3D("fog", fog.source, shaderOptions(fog)), steps: fog.steps, reach: fog.reach };
}
