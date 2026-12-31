import type { Type } from "@/components/factory/api";
import { Types } from "@/components/factory/types";
import { optionalNumber } from "@/components/modules/three-entries";
import { fitting3D } from "@/render3d/fits3d";
import { REALISTIC, type LightingData3D } from "@/render3d/lighting";
import { isLitMaterial3D } from "@/render3d/material-lit";
import type { Scene3D } from "@/render3d/scene3d";
import { resolveIndirect3D, type Indirect3D, type MovingIndirect3D } from "@/render3d/scene-settings";
import type { ToneData3D } from "@/render3d/tone";
import { INDIRECT_FITS } from "./stage-kinds3d";

/** A 3D stage's indirect light: what stands near takes from the light all around, and what comes back off it. */

/**
 * A stage's `indirect` where it states none: on, but where colours are to stay as written (`tone: null`) or nothing in
 * `scene` is drawn in real light.
 */
export function indirectOf(asked: Indirect3D | undefined, tone: ToneData3D | null | undefined, scene?: Scene3D): Indirect3D {
    return asked ?? (tone !== null && (scene === undefined || scene.ops().some((op) => inRealLight(op, scene.lightingDescriptor()))));
}

function inRealLight(op: ReturnType<Scene3D["ops"]>[number], lighting: LightingData3D | null): boolean {
    if (op.kind === "model") return true;
    if (op.kind !== "mesh" && op.kind !== "instances") return false;
    const { material } = op;
    return isLitMaterial3D(material) ? ["realistic", "shader"].includes((material.lighting ?? lighting ?? REALISTIC).type) : material.type === "surface";
}

/** Its settings as numbers: none of it at 0. */
function amounts(value: Indirect3D | undefined): MovingIndirect3D {
    return resolveIndirect3D(value) ?? { strength: 0 };
}

function lerpIndirect(from: Indirect3D = true, to: Indirect3D = true, t: number): Indirect3D | undefined {
    if (t <= 0) return from;
    if (t >= 1) return to;
    const a = amounts(from), b = amounts(to);
    const mix = (x: number, y: number) => x + (y - x) * t;
    const strength = mix(a.strength ?? 1, b.strength ?? 1);
    // Where there is none of it, only its strength moves.
    if (a.strength === 0) return { ...b, strength };
    if (b.strength === 0) return { ...a, strength };
    // Found one way or the other: that changes halfway.
    const rays = (t < 0.5 ? a : b).rays;
    const out: MovingIndirect3D = { strength, bounce: mix(a.bounce ?? 1, b.bounce ?? 1), ...(rays !== undefined && { rays }) };
    const own = (v: MovingIndirect3D) => v.ownReach ?? (v.reach === undefined ? 1 : 0);
    if (own(a) === 1 && own(b) === 1) return out;
    return { ...out, reach: mix(a.reach ?? 0, b.reach ?? 0), ...(own(a) + own(b) > 0 && { ownReach: mix(own(a), own(b)) }) };
}

/** The `indirect` entry. */
export function indirectEntry(): Type<Indirect3D | undefined> {
    return Types.custom<Indirect3D | undefined>(undefined, {
        resolve: (value) => (typeof value === "object" && value !== null ? fitting3D(INDIRECT_FITS, value) : value),
        lerp: lerpIndirect,
        kind: "indirect3d",
    });
}

/** Its own fields, each moving from where it stands. */
export const indirectTo = {
    args: {
        strength: optionalNumber({ min: 0, step: 0.05 }),
        reach: optionalNumber({ min: 0, step: 0.1 }),
        bounce: optionalNumber({ min: 0, step: 0.05 }),
    },
} as const;

/** `indirect` with `fields` moved by `t`. */
export function indirectToFrame(indirect: Indirect3D | undefined, fields: Readonly<Record<string, unknown>>, t: number): Indirect3D {
    const given = Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
    const { ownReach, ...from } = amounts(indirect) as MovingIndirect3D;
    const to = { ...from, ...given, ...(ownReach !== undefined && given.reach === undefined && { ownReach }) };
    return lerpIndirect(amounts(indirect), to, t) ?? false;
}
