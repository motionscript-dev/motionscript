import { lerpColor3D, resolveColor3D } from "@/attributes/render3d/orbit";
import type { Color, NormalizedColor } from "@/attributes/shape/fill/color/parser";
import type { Type } from "@/components/factory/api";
import { Types } from "@/components/factory/types";
import { optionalColor, optionalNumber, optionalVector3 } from "@/components/modules/three-entries";
import { fitLight3D, isParallel3D, LIGHT_DEFAULTS, LIGHT_TYPES, lightColor3D, lightScripts3D, wholeLight3D, type LightData3D, type LightType3D } from "@/render3d/light";
import { applyMatrix4, invert4 } from "@/render3d/matrix4";
import { forEachPlaced3D } from "@/render3d/place3d";
import type { Scene3D } from "@/render3d/scene3d";
import { lerpScript3D } from "@/render3d/shader";
import { resolveVector3, type Vector3, type Vector3Input } from "@/render3d/vector3";

/**
 * A 3D stage's lights as one entry: a list of differently shaped items, as a fill list is. Each is a light as
 * `ctx.light` takes it ({@link LightData3D}).
 */

/** One light on a 3D stage, as written. */
export type StageLight3D = LightData3D;
export type StageLightType3D = LightType3D;

type Resolved<L> = {
    readonly [K in keyof L as K extends "temperature" | "only" | Unset<L> ? never : K]-?: K extends "type" ? L[K]
        : K extends "color" | "sky" | "ground" ? NormalizedColor
        : K extends "position" | "target" ? Vector3
        : Exclude<L[K], undefined>;
} & { readonly temperature?: number; readonly only?: readonly string[] } & { readonly [K in Unset<L> & keyof L]?: L[K] };
/** What a light written in WGSL has only where it is given. */
type Unset<L> = L extends { type: "shader" } ? "orbit" | "elevation" | "uniforms" | "textures" | "buffers" : never;
type EachResolved<L> = L extends LightData3D ? Resolved<L> : never;

/** A stage light with every field its type takes filled in; `temperature` and `only` just where they are given. */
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
 * host's panel shows the resolved list, so dropping it would delete what was just added) and draws nothing. A wrong value
 * is its default, and `lightIssues3D` says so.
 */
export function resolveStageLight(light: StageLight3D): StageLightResolved3D {
    if (!isObject(light) || !isType(light.type)) return light as unknown as StageLightResolved3D;
    const base = LIGHT_DEFAULTS[light.type] as unknown as Record<string, unknown>;
    const given = fitLight3D(light) as unknown as Record<string, unknown>;
    const { light: script, shadow } = lightScripts3D(light);
    // One whose script is wrong is kept as it is, for the renderer to say so.
    if (light.type === "shader" && !script) return light as unknown as StageLightResolved3D;
    const out: Record<string, unknown> = { type: light.type, ...script };
    if (light.type === "shader" && isParallel3D(light)) {
        const { orbit, elevation, size } = wholeLight3D(fitLight3D(light));
        Object.assign(given, { orbit, elevation, size });
        Object.assign(out, { orbit, elevation });
    }
    for (const key of Object.keys(base)) {
        if (key === "type") continue;
        const value = given[key] ?? base[key];
        out[key] = key === "color" || key === "sky" || key === "ground"
            ? resolveColor3D(value as Color)
            : key === "position" || key === "target"
                ? resolveVector3(value as Vector3Input)
                : value;
    }
    if (light.type === "shader" && isParallel3D(light)) delete out.position, delete out.target;
    if (shadow) out.shadow = { type: "shader", ...shadow };
    if (light.type !== "sky" && given.temperature !== undefined) out.temperature = given.temperature;
    if (given.only) out.only = given.only;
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
    const [a, b] = [lightScripts3D(from as LightData3D), lightScripts3D(to as LightData3D)];
    if (a.light?.source !== b.light?.source) return t < 1 ? from : to;
    const { only } = t < 1 ? from : to;
    if (only) out.only = only;
    if (a.light && b.light) Object.assign(out, lerpScript3D(a.light, b.light, t));
    for (const [key, end] of Object.entries(end3d)) {
        if (key === "type" || key === "only" || b.light && key in b.light) continue;
        const start = start3d[key];
        if (key === "shadow" && a.shadow && b.shadow) {
            out[key] = { type: "shader", ...lerpScript3D(a.shadow, b.shadow, t) };
            continue;
        }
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

/** The light from casting lights beside which a studio's own shadow is gone: past it one hardly shows, and costs as much as any. */
const OUTSHONE = 0.25;

/** What a scene's own lights bring, 0 to 1. */
export interface Lit3D {
    /** The light on what the scene is of, next to a well lit subject's 1. */
    readonly light: number;
    /** How much of a studio's own shadow the ones that cast take away. */
    readonly cast: number;
}

/** How much of a well lit scene's light the lights of `scene` bring to `subject`, for a studio to dim by no more than they add. */
export function howLit(scene: Scene3D, subject: Vector3): Lit3D {
    let light = 0, cast = 0;
    const seen = (color: Color | undefined, temperature?: number) => {
        const [r, g, b] = lightColor3D(resolveColor3D(color ?? "#ffffff"), temperature);
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    forEachPlaced3D(scene, (op, world) => {
        if (op.kind !== "light" || !isType(op.light.type)) return;
        const own: LightData3D = fitLight3D(op.light);
        // One for a few objects leaves the rest to the studio.
        if (own.only) return;
        const { intensity } = wholeLight3D(own) as { intensity: number };
        if (!(intensity > 0)) return;
        let brings = intensity * (own.type === "sky" ? (seen(own.sky ?? LIGHT_DEFAULTS.sky.sky) + seen(own.ground ?? LIGHT_DEFAULTS.sky.ground)) / 2 : seen(own.color, own.temperature));
        if (own.type === "lamp") {
            // Measured a metre off, in the space of its node.
            const inside = invert4(world);
            const to = inside && applyMatrix4(inside, subject), at = resolveVector3(own.position ?? LIGHT_DEFAULTS.lamp.position);
            const away = to ? Math.hypot(to.x - at.x, to.y - at.y, to.z - at.z) : Infinity;
            const left = own.distance ? Math.max(1 - (away / own.distance) ** 4, 0) ** 2 : 1;
            brings *= left / Math.max(away, (own.size ?? LIGHT_DEFAULTS.lamp.size) / 2, 1e-6) ** 2;
        }
        if (!(brings > 0)) return;
        light += brings;
        if (own.type !== "ambient" && own.type !== "sky" && own.shadow !== false) cast += brings;
    }, undefined, "light");
    return { light: Math.min(light, 1), cast: Math.min(cast / OUTSHONE, 1) };
}
