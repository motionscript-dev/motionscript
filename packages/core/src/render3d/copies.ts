import type { Transform3D } from "./transform";

/**
 * Where many copies stand, as flat arrays of numbers: far quicker to fill and to draw than a {@link Transform3D} for each,
 * for thousands that move every frame.
 */
export interface FlatInstances3D {
    /** `x, y, z` of each copy, one after another. Their number is how many copies there are. */
    readonly positions: ArrayLike<number>;
    /** How each is turned about x, y and z, in degrees: three numbers a copy, as {@link Transform3D.rotation}. */
    readonly rotations?: ArrayLike<number>;
    /** One number a copy, or three for x, y and z. Default 1. */
    readonly scales?: ArrayLike<number>;
}

/** Where the copies of `instances` stand: a placement for each, or all of them as flat arrays. */
export type Instances3DInput = readonly Transform3D[] | FlatInstances3D;

/** @internal */
export const isFlat3D = (of: Instances3DInput): of is FlatInstances3D => !Array.isArray(of);

/** @internal How many copies there are. */
export const placeCount3D = (of: Instances3DInput): number => isFlat3D(of) ? of.positions.length / 3 : of.length;

/** @internal What is wrong with `of` as the places of copies, with what to write; `undefined` where nothing is. */
export function instancesIssue3D(of: unknown): string | undefined {
    if (Array.isArray(of)) return undefined;
    const { positions, rotations, scales } = (of ?? {}) as Partial<FlatInstances3D>;
    if (typeof positions?.length !== "number") {
        return "Graphics3D.instances needs `instances`, a list with a place for each copy or `{ positions, rotations, scales }` as flat arrays: write `g.instances(geometry, { instances: places, material })`.";
    }
    const n = positions.length / 3;
    if (!Number.isInteger(n)) return `The \`positions\` of \`instances\` are three numbers a copy, and ${positions.length} don't come out in threes.`;
    if (rotations && rotations.length !== n * 3) return `The \`rotations\` of \`instances\` are three numbers a copy: ${n * 3} for these ${n}, not ${rotations.length}.`;
    if (scales && scales.length !== n && scales.length !== n * 3) return `The \`scales\` of \`instances\` are one number a copy or three: ${n} or ${n * 3} for these ${n}, not ${scales.length}.`;
    return undefined;
}

/** @internal The same places, one by one. */
export function placesOf3D(of: Instances3DInput): readonly Transform3D[] {
    if (!isFlat3D(of)) return of;
    const { positions, rotations, scales } = of, n = positions.length / 3, even = scales?.length === n;
    const three = (a: ArrayLike<number>, i: number): [number, number, number] => [a[i * 3], a[i * 3 + 1], a[i * 3 + 2]];
    return Array.from({ length: n }, (_, i) => ({
        position: three(positions, i),
        ...(rotations && { rotation: three(rotations, i) }),
        ...(scales && { scale: even ? scales[i] : three(scales, i) }),
    }));
}
