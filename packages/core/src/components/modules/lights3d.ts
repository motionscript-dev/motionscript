import { lerpColor3D, resolveColor3D } from "@/attributes/render3d/orbit";
import type { Color, NormalizedColor } from "@/attributes/shape/fill/color/parser";
import type { Type } from "@/components/factory/api";
import { Types } from "@/components/factory/types";
import { optionalColor, optionalNumber, optionalVector3 } from "@/components/modules/three-entries";
import { LIGHT_DEFAULTS, LIGHT_TYPES, type LightData3D, type LightType3D } from "@/render3d/light";
import type { Scene3D } from "@/render3d/scene3d";
import { resolveVector3, type Vector3, type Vector3Input } from "@/render3d/vector3";

/**
 * A 3D stage's lights as one entry: a list of differently shaped items, as a fill list is. Each is a light as
 * `ctx.light` takes it ({@link LightData3D}).
 */

/** One light on a 3D stage, as written. */
export type StageLight3D = LightData3D;
export type StageLightType3D = LightType3D;

type Resolved<L> = {
    readonly [K in keyof L as K extends "temperature" ? never : K]-?: K extends "type" ? L[K]
        : K extends "color" | "sky" | "ground" ? NormalizedColor
        : K extends "position" | "target" ? Vector3
        : Exclude<L[K], undefined>;
} & { readonly temperature?: number };
type EachResolved<L> = L extends LightData3D ? Resolved<L> : never;

/** A stage light with every field its type takes filled in; `temperature` only where it is given. */
export type StageLightResolved3D = EachResolved<LightData3D>;

/** A key light from above and to the right, with its shadow, and a dim fill from everywhere. */
export function stageRig(options: { ambient?: number; ambientColor?: Color; key?: number; keyColor?: Color } = {}): StageLight3D[] {
    return [
        { type: "ambient", color: options.ambientColor ?? "#ffffff", intensity: options.ambient ?? 0.3 },
        { type: "sun", color: options.keyColor ?? "#ffffff", intensity: options.key ?? 1 },
    ];
}

const isObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);

function isType(type: unknown): type is StageLightType3D {
    return typeof type === "string" && (LIGHT_TYPES as readonly string[]).includes(type);
}

/**
 * Every field of `light`'s type, the unset ones from its defaults. An item of no known type is kept as written (a
 * host's panel shows the resolved list, so dropping it would delete what was just added) and draws nothing.
 */
export function resolveStageLight(light: StageLight3D): StageLightResolved3D {
    if (!isObject(light) || !isType(light.type)) return light as unknown as StageLightResolved3D;
    const base = LIGHT_DEFAULTS[light.type] as unknown as Record<string, unknown>;
    const out: Record<string, unknown> = { type: light.type };
    for (const key of Object.keys(base)) {
        if (key === "type") continue;
        const value = (light as unknown as Record<string, unknown>)[key] ?? base[key];
        out[key] = key === "color" || key === "sky" || key === "ground"
            ? resolveColor3D(value as Color)
            : key === "position" || key === "target"
                ? resolveVector3(value as Vector3Input)
                : value;
    }
    if (light.type !== "sky" && light.temperature !== undefined) out.temperature = light.temperature;
    return out as unknown as StageLightResolved3D;
}

export function resolveStageLights(lights: readonly StageLight3D[] | undefined): StageLightResolved3D[] {
    return Array.isArray(lights) ? lights.map(resolveStageLight) : [];
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** What a light without a temperature tweens from, or to, beside one that has it. */
const plainWhite = (beside: StageLightResolved3D) => (beside.temperature === undefined ? {} : { temperature: 6500 });

/** Two lights of one type blend field by field; of two types, or with a switch between them, they swap at the end. */
function lerpLight(from: StageLightResolved3D, to: StageLightResolved3D, t: number): StageLightResolved3D {
    if (!isObject(from) || !isObject(to) || from.type !== to.type) return t < 1 ? from : to;
    const out: Record<string, unknown> = { type: to.type };
    const [start3d, end3d] = [{ ...plainWhite(to), ...from }, { ...plainWhite(from), ...to }] as unknown as Record<string, unknown>[];
    for (const [key, end] of Object.entries(end3d)) {
        if (key === "type") continue;
        const start = start3d[key];
        if (typeof start === "number" && typeof end === "number") out[key] = lerp(start, end, t);
        else if (Array.isArray(start) && Array.isArray(end) && start.length === 4) out[key] = lerpColor3D(start as NormalizedColor, end as NormalizedColor, t);
        else if (isObject(start) && isObject(end) && typeof start.x === "number") {
            out[key] = { x: lerp(start.x, end.x as number, t), y: lerp(start.y as number, end.y as number, t), z: lerp(start.z as number, end.z as number, t) };
        } else out[key] = t < 1 ? start : end;
    }
    return out as StageLightResolved3D;
}

/** The light at no strength: what one fades in from, or out to. */
function dark(light: StageLightResolved3D): StageLightResolved3D {
    return isObject(light) && typeof light.intensity === "number" ? { ...light, intensity: 0 } : light;
}

/** Item by item: a light only one end has fades in from dark or out to it, and leaves the list when the tween lands. */
export function lerpStageLights(from: readonly StageLightResolved3D[], to: readonly StageLightResolved3D[], t: number): StageLightResolved3D[] {
    if (t >= 1) return [...to];
    const out: StageLightResolved3D[] = [];
    for (let i = 0; i < Math.max(from.length, to.length); i++) {
        const a = from[i];
        const b = to[i];
        out.push(a && b ? lerpLight(a, b, t) : a ? lerpLight(a, dark(a), t) : lerpLight(dark(b!), b!, t));
    }
    return out;
}

/** The `lights` entry: none by default, since the stage's studio lights it. */
export function lightsEntry(initial: StageLight3D[] = []): Type<StageLight3D[], StageLightResolved3D[]> {
    return Types.custom<StageLight3D[], StageLightResolved3D[]>(initial, {
        resolve: resolveStageLights,
        lerp: lerpStageLights,
        kind: "lights",
    });
}

/** Light `light` of the list, `fields` moving from where they stand. */
export const lightTo = {
    args: {
        light: Types.number(0, { min: 0, step: 1 }),
        color: optionalColor(),
        temperature: optionalNumber({ min: 1700, max: 12000, step: 100, unit: "K" }),
        intensity: optionalNumber({ min: 0, step: 0.05 }),
        orbit: optionalNumber({ step: 1, unit: "°" }),
        elevation: optionalNumber({ min: -90, max: 90, step: 1, unit: "°" }),
        position: optionalVector3("snap"),
        target: optionalVector3("snap"),
        size: optionalNumber({ min: 0, step: 0.1 }),
        width: optionalNumber({ min: 0, step: 0.1 }),
        height: optionalNumber({ min: 0, step: 0.1 }),
    },
} as const;

/** The list with light `index` moved toward `fields` by `t`: what `lightTo` writes each frame. */
export function lightToFrame(
    lights: readonly StageLightResolved3D[],
    index: number,
    fields: { color?: NormalizedColor; temperature?: number; intensity?: number; orbit?: number; elevation?: number; position?: Vector3; target?: Vector3; size?: number; width?: number; height?: number },
    t: number,
): StageLightResolved3D[] {
    const i = Math.round(index);
    const from = lights[i];
    if (!isObject(from)) return [...lights];
    const target: Record<string, unknown> = { ...from };
    for (const [key, value] of Object.entries(fields)) {
        if (value === undefined || !(key in from || (key === "temperature" && from.type !== "sky"))) continue;
        target[key] = key === "color" ? resolveColor3D(value as Color) : value;
    }
    const out = [...lights];
    out[i] = lerpLight(from, target as StageLightResolved3D, t);
    return out;
}

/** The lights as the scene records them. An item of no known type is recorded as it is, for the renderer to say so; one with no strength adds nothing. */
export function lightStage(scene: Scene3D, lights: readonly StageLightResolved3D[]): void {
    for (const light of lights) {
        if (isObject(light) && !(isType(light.type) && !(light.intensity > 0))) scene.light(light as LightData3D);
    }
}

/** How far a scene is lit by lights of its own, 0 to 1: any light that can be seen counts, and one fading in counts as it comes. */
export function howLit(scene: Scene3D): number {
    let strongest = 0;
    for (const op of scene.ops()) if (op.kind === "light") strongest = Math.max(strongest, op.light.intensity ?? 1);
    return Math.min(strongest / 0.1, 1);
}
