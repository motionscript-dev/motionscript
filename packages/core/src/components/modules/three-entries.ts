import type { Color, NormalizedColor } from "@/attributes/shape/fill/color/parser";
import { colorOps } from "@/attributes/shape/fill/lerp";
import type { Vector2 } from "@/attributes/layout/vector2";
import type { PathData } from "@/render/descriptors/path";
import { lerpOptionalVector3, resolveOptionalVector3, resolveVector3, type Vector3, type Vector3Input } from "@/render3d/vector3";
import type { Type } from "@/components/factory/api";
import type { Extent3D } from "@/components/trees/three/node3d";
import { Types, type EntryOptions } from "@/components/factory/types";
import { lerpNumber } from "@/tween/lerp";

/** The 3D tree's entries that start unset: the renderer's own default applies until one is given. */

export function optional<T>(): Type<T | undefined> {
    return Types.custom<T | undefined>(undefined);
}

type Lerp<T> = (from: T | undefined, to: T | undefined, t: number) => T | undefined;

/** `lerp` between two values that are set. Nothing says where to start from an unset one, so it holds and changes at the end. */
const held = <T>(lerp: (from: T, to: T, t: number) => T): Lerp<T> => (from, to, t) => (from === undefined || to === undefined ? (t < 1 ? from : to) : lerp(from, to, t));

/** A number, unset until given, with a number's hints; `lerp` says how it tweens from unset. */
export function optionalNumber<const H extends NumberHints>({ lerp = held(lerpNumber), ...hints }: H & { lerp?: Lerp<number> }): Type<number | undefined> {
    return Types.custom<number | undefined, number | undefined, NumberHints>(undefined, { kind: "number", lerp, ...hints }) as Type<number | undefined>;
}

/** A size along one axis, unset until given, or `"fill"` for the parent's inside box there (`Types.extent`). */
export function optionalExtent<const H extends NumberHints>(hints: H): Type<Extent3D | undefined, number | undefined> {
    return Types.custom<Extent3D | undefined, number | undefined, H>(undefined, { kind: "extent", ...hints }) as Type<Extent3D | undefined, number | undefined>;
}

export interface NumberHints extends EntryOptions {
    readonly min?: number;
    readonly max?: number;
    readonly step?: number;
    readonly unit?: string;
}

/** A switch, unset until given. */
export function optionalBoolean(): Type<boolean | undefined> {
    return Types.custom<boolean | undefined>(undefined, { kind: "boolean" });
}

/** One of a few names, whose value may also be written another way (a switch, unset); `resolve` names what it can. */
export function choice<T>(initial: T, options: readonly string[], resolve?: (value: T) => T): Type<T> {
    return Types.custom<T>(initial, { kind: "enum", options, ...(resolve && { resolve }) } as never);
}

/** A value a number editor edits (a count pair or a tuple as its parts), unset until given. */
export function optionalNumeric<T>(hints: NumberHints): Type<T | undefined> {
    const lerp = (from: unknown, to: unknown, t: number) => (typeof from === "number" && typeof to === "number" ? lerpNumber(from, to, t) : t < 1 ? from : to);
    return optionalNumber({ ...hints, lerp: lerp as never }) as unknown as Type<T | undefined>;
}

/** A path, unset until given. */
export function optionalPath(): Type<PathData | undefined> {
    return Types.custom<PathData | undefined>(undefined, { kind: "path" });
}

/** A list of points, unset until given; two lists of one length blend point by point, others swap at the end. */
export function optionalPoints<P extends Vector2 | Vector3Input>(item: "vector2" | "vector3"): Type<readonly P[] | undefined> {
    return Types.custom<readonly P[] | undefined>(undefined, { kind: "list", item: { kind: item }, lerp: lerpPoints as never } as never);
}

function lerpPoints(from: readonly unknown[] | undefined, to: readonly unknown[] | undefined, t: number): readonly unknown[] | undefined {
    if (!from || !to || from.length !== to.length) return t < 1 ? from : to;
    return to.map((end, i) => {
        const a = resolveVector3(from[i] as Vector3Input);
        const b = resolveVector3(end as Vector3Input);
        const z = typeof end === "object" && end !== null && !Array.isArray(end) && !("z" in end);
        const x = a.x + (b.x - a.x) * t;
        const y = a.y + (b.y - a.y) * t;
        return z ? { x, y } : { x, y, z: a.z + (b.z - a.z) * t };
    });
}

export function optionalColor(lerp: Lerp<NormalizedColor> = held(colorOps.lerp)): Type<Color | undefined, NormalizedColor | undefined> {
    return Types.custom<Color | undefined, NormalizedColor | undefined>(undefined, {
        resolve: (v) => (v === undefined ? undefined : colorOps.resolve(v)),
        lerp,
        kind: "color",
    });
}

/** A point, unset until given: tweening from unset starts at the origin, or snaps. */
export function optionalVector3(unset: "origin" | "snap"): Type<Vector3Input | undefined, Vector3 | undefined> {
    return Types.custom<Vector3Input | undefined, Vector3 | undefined>(undefined, {
        resolve: resolveOptionalVector3,
        lerp: (from, to, t) => lerpOptionalVector3(from, to, t, unset),
        kind: "vector3",
    });
}

/** Each of `keys` the state has set: what a scene descriptor takes. */
export function defined<T>(s: object, keys: readonly string[]): T {
    const out: Record<string, unknown> = {};
    for (const key of keys) {
        const value = (s as Record<string, unknown>)[key];
        if (value !== undefined) out[key] = value;
    }
    return out as T;
}

/** `{ type, ...defined(s, keys) }`. */
export function stated<T>(type: string, s: object, keys: readonly string[]): T {
    return { type, ...defined<object>(s, keys) } as T;
}
