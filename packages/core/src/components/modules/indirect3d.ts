import type { Type } from "@/components/factory/api";
import { Types } from "@/components/factory/types";
import { optionalNumber } from "@/components/modules/three-entries";
import { fitting3D } from "@/render3d/fits3d";
import { resolveIndirect3D, type Indirect3D, type IndirectSettings3D } from "@/render3d/scene-settings";
import { INDIRECT_FITS } from "./stage-kinds3d";

/** A 3D stage's indirect light: what stands near takes from the light all around, and what comes back off it. */

type Amounts = IndirectSettings3D;

/** Its settings as numbers: none of it at 0. */
function amounts(value: Indirect3D | undefined): Amounts {
    return resolveIndirect3D(value) ?? { strength: 0 };
}

function lerpIndirect(from: Indirect3D | undefined, to: Indirect3D | undefined, t: number): Indirect3D | undefined {
    if (t <= 0) return from;
    if (t >= 1) return to;
    const a = amounts(from), b = amounts(to);
    const mix = (x: number, y: number) => x + (y - x) * t;
    const out: Amounts = { strength: mix(a.strength ?? 1, b.strength ?? 1), bounce: mix(a.bounce ?? 1, b.bounce ?? 1) };
    // The renderer's own reach has no number here: a tween to or from it takes the one that is written.
    const reach = a.reach !== undefined && b.reach !== undefined ? mix(a.reach, b.reach) : a.reach ?? b.reach;
    return reach === undefined ? out : { ...out, reach };
}

/** The `indirect` entry. */
export function indirectEntry(initial: Indirect3D): Type<Indirect3D> {
    return Types.custom<Indirect3D>(initial, {
        resolve: (value) => (typeof value === "object" && value !== null ? fitting3D(INDIRECT_FITS, value) : value),
        lerp: lerpIndirect as (from: Indirect3D, to: Indirect3D, t: number) => Indirect3D,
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
    const from = amounts(indirect);
    return lerpIndirect(from, { ...from, ...given }, t) ?? false;
}
