import type { Type } from "@/components/factory/api";
import { Types } from "@/components/factory/types";
import { lerpStageShader, resolveStageShader, type StageShaderResolved3D } from "@/components/modules/shader3d";
import { optionalNumber } from "@/components/modules/three-entries";
import { environmentData3D, turnOf3D, type Environment3D, type EnvironmentLook3D } from "@/render3d/environment";
import { lerpVector3, resolveVector3, type Vector3Input } from "@/render3d/vector3";
import type { EnvironmentData3D } from "@/render3d/scene-settings";
import type { Lit3D } from "@/components/modules/lights3d";
import { lerpStudio3D, studioData3D, type StudioOptions3D } from "@/render3d/studio";
import { fitting3D } from "@/render3d/fits3d";
import { fittingPanels3D, STAGE_ENVIRONMENT_FIELDS, STAGE_FIELD_FITS } from "./stage-kinds3d";

/**
 * A 3D stage's surroundings as one entry: what lights it from every side, and may be seen behind it. Unset, it is the
 * photo studio, alone or as a dim fill beside the stage's lights ({@link defaultEnvironment3D}).
 */

/** A stage's surroundings, which `Env` builds; `null` is nothing all around: only the lights light the scene, and metal has nothing to show. */
export type StageEnvironment3D = Environment3D;
export type StageEnvironmentType3D = StageEnvironment3D["type"];

export { STAGE_ENVIRONMENT_TYPES } from "./stage-kinds3d";

/** What every environment starts as. */
export const STAGE_ENVIRONMENT_DEFAULTS: Readonly<Required<EnvironmentLook3D> & { rotation: number }> = { intensity: 1, rotation: 0, background: false, blur: 0 };

type ResolvedCommon = Required<EnvironmentLook3D> & {
    /** How far its `intensity` was said: 0 for a studio that says none, which is dimmed beside lights, 1 (the default) as bright as written. */
    own?: number;
};
export type StageEnvironmentResolved3D =
    | (ResolvedCommon & StudioOptions3D & { type: "studio" })
    | (ResolvedCommon & { type: "image"; src?: string; faces?: readonly string[]; sun?: boolean })
    | (ResolvedCommon & StageShaderResolved3D & { type: "shader" });

/** One environment giving way to another: only a tween's value, never written. */
interface EnvironmentBlend3D {
    type: "blend";
    from: StageEnvironmentResolved3D;
    to: StageEnvironmentResolved3D;
    amount: number;
}

/** An environment entry's value: one kind of surroundings, two as one becomes the other, `null` for nothing, or unset. */
export type EnvironmentEntryValue3D = StageEnvironmentResolved3D | EnvironmentBlend3D | null | undefined;

export function isStageEnvironment(value: unknown): value is StageEnvironment3D {
    return typeof value === "object" && value !== null && Object.hasOwn(STAGE_ENVIRONMENT_FIELDS, String((value as { type?: unknown }).type));
}

/** A tween's value comes back through `resolve`. */
function isBlend(value: unknown): value is EnvironmentBlend3D {
    return typeof value === "object" && value !== null && (value as { type?: unknown }).type === "blend";
}

export function resolveEnvironment(written: StageEnvironment3D | EnvironmentBlend3D): StageEnvironmentResolved3D | EnvironmentBlend3D {
    if (written.type === "blend") return written;
    const value = fitting3D(STAGE_FIELD_FITS, written);
    const own = value.type === "shader" ? resolveStageShader(value) : value;
    // A studio is there to light the scene; a picture or a sky is a place, as bright as it is.
    const unsaid = value.type === "studio" && value.intensity === undefined;
    const panels = value.type === "studio" && value.panels !== undefined && { panels: fittingPanels3D(value.panels) };
    return { ...STAGE_ENVIRONMENT_DEFAULTS, ...(unsaid && { own: 0 }), ...own, ...panels } as StageEnvironmentResolved3D;
}

const mix = (a: number, b: number, t: number) => a + (b - a) * t;

const mixTurn = (a: number | Vector3Input, b: number | Vector3Input, t: number) =>
    (typeof a === "number" && typeof b === "number" ? mix(a, b, t) : lerpVector3(resolveVector3(turnOf3D(a) ?? 0), resolveVector3(turnOf3D(b) ?? 0), t));

/** `from` on its way to `to` where one map can show it: the same source, a sky's uniforms, or a studio's panels moving. */
function lerpSource(from: StageEnvironmentResolved3D, to: StageEnvironmentResolved3D, t: number): StageEnvironmentResolved3D | null {
    if (from.type === "studio" && to.type === "studio") {
        // Two layouts' panels have nothing to do with each other: those cross over.
        if (from.layout !== to.layout && !(from.panels && to.panels)) return null;
        if (![from, to].some((s) => s.panels ?? s.floor ?? s.backdrop)) return to;
        const studio = lerpStudio3D(studioData3D(from), studioData3D(to), t);
        return studio && { ...to, ...studio };
    }
    if (from.type === "image" && to.type === "image") return from.src === to.src && String(from.faces) === String(to.faces) && (from.sun ?? false) === (to.sun ?? false) ? to : null;
    if (from.type === "shader" && to.type === "shader") return from.source === to.source ? lerpStageShader(from, to, t) : null;
    return null;
}

/** What an unset environment is to a tween: the studio it stands for. */
const STUDIO: StageEnvironmentResolved3D = { ...STAGE_ENVIRONMENT_DEFAULTS, type: "studio", own: 0 };

/** Light, turn and blur blend; two sources cross over, and one from or to none dims. */
export function lerpEnvironment(start: EnvironmentEntryValue3D, end: EnvironmentEntryValue3D, t: number): EnvironmentEntryValue3D {
    if (t <= 0) return start;
    if (t >= 1 || (start === undefined && end === undefined)) return end;
    const from = start === undefined ? STUDIO : start, to = end === undefined ? STUDIO : end;
    if (from === null) return to && dimmed(to, t);
    if (to === null) return dimmed(from, 1 - t);
    // A change cut off by another goes on from whichever it was nearer to.
    const a = settled(from), b = settled(to);
    const source = lerpSource(a, b, t);
    if (!source) return { type: "blend", from: a, to: b, amount: t };
    return {
        ...source,
        intensity: mix(a.intensity, b.intensity, t),
        rotation: mixTurn(a.rotation, b.rotation, t),
        blur: mix(a.blur, b.blur, t),
        own: mix(a.own ?? 1, b.own ?? 1, t),
        background: a.background,
    };
}

function settled(value: StageEnvironmentResolved3D | EnvironmentBlend3D): StageEnvironmentResolved3D {
    return value.type !== "blend" ? value : value.amount < 0.5 ? value.from : value.to;
}

function dimmed(value: StageEnvironmentResolved3D | EnvironmentBlend3D, by: number): StageEnvironmentResolved3D | EnvironmentBlend3D {
    return value.type === "blend" ? { ...value, from: dimmed(value.from, by) as StageEnvironmentResolved3D, to: dimmed(value.to, by) as StageEnvironmentResolved3D } : { ...value, intensity: value.intensity * by };
}

/** The `environment` entry: the studio while unset. */
export function environmentEntry(): Type<StageEnvironment3D | null | undefined, EnvironmentEntryValue3D> {
    return Types.custom<StageEnvironment3D | null | undefined, EnvironmentEntryValue3D>(undefined, {
        resolve: (value) => (value === null ? null : isStageEnvironment(value) || isBlend(value) ? resolveEnvironment(value) : undefined),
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

/** `environment` with `fields` moved by `t`. */
export function environmentToFrame(written: EnvironmentEntryValue3D, fields: Readonly<Record<string, unknown>>, t: number): StageEnvironmentResolved3D | null {
    if (written === null) return null;
    const environment = written ?? STUDIO;
    const given = Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
    if (given.intensity !== undefined) given.own = 1;
    const moved = (of: StageEnvironmentResolved3D) => lerpEnvironment(of, { ...of, ...given } as StageEnvironmentResolved3D, t) as StageEnvironmentResolved3D;
    if (environment.type !== "blend") return moved(environment);
    // What a frame of a command holds is typed as what a document may; `resolve` lets a blend through.
    return { ...environment, from: moved(environment.from), to: moved(environment.to) } as unknown as StageEnvironmentResolved3D;
}

/** How much of the studio is left beside lights of the scene's own that light it well: enough that metal has something to show and no shadow is black. */
const FILL = 0.35;

const UNLIT: Lit3D = { light: 0, cast: 0 };

/** The scene's environment, or `undefined` for none. Unset it is the product studio, which gives way to what the scene's own lights bring. */
export function environmentData(environment: EnvironmentEntryValue3D, lit: Lit3D = UNLIT): EnvironmentData3D | undefined {
    if (environment === null) return undefined;
    const value = environment ?? STUDIO;
    if (value.type === "blend") {
        const { from, to, amount } = value;
        const [a, b] = [environmentData(from, lit), environmentData(to, lit)];
        if (!a || !b) return environmentData(a ? { ...from, intensity: from.intensity * (1 - amount) } : { ...to, intensity: to.intensity * amount }, lit);
        return { ...b, background: from.background, blur: mix(from.blur, to.blur, amount), blend: { from: a, amount } };
    }
    const { own = 1 } = value;
    const intensity = value.intensity * mix(1, FILL, lit.light * (1 - own));
    const data = environmentData3D({ ...value, intensity });
    return data ? { ...data, ...(data.studio && lit.cast > 0 && { shadow: 1 - lit.cast }) } : undefined;
}
