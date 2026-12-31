import { evaluateParametric, type BufferGeometry3D, type Geometry3D } from "./geometry";
import { placesOf3D, type Instances3DInput } from "./copies";
import type { LineShape3D } from "./line-stroke";
import { applyMatrix4, transformMatrix4, type Matrix4 } from "./matrix4";
import { solidOf } from "./solid/solid";
import type { Vector3 } from "./vector3";

/**
 * Axis-aligned bounds for the 3D descriptors, for an editor to box a mesh it did not build.
 *
 * **Worked out, not sampled**: a solid's box comes from its steps' numbers, so nothing has to be built to ask for it.
 * It is never too small, but may be loose: a partial sweep counts as the full figure, and what is cut away still counts.
 *
 * **`null` means "no answer", not "empty"**: a loaded model file, a rasterized path, or a user callback that may read
 * the frame clock (a `Geo.parametric` without `changes`) can't be measured here. The caller draws no box; a wrong box is worse than none.
 */

/** An axis-aligned box. `min` is corner-wise minimum, not a point on the mesh. */
export interface Box3 {
    min: Vector3;
    max: Vector3;
}

/** @internal A box centred on the origin with the given half-extents. */
export function centeredBox3(hx: number, hy: number, hz: number): Box3 {
    return { min: { x: -hx, y: -hy, z: -hz }, max: { x: hx, y: hy, z: hz } };
}

/** @internal The union of two boxes; either may be `null`. */
export function unionBox3(a: Box3 | null, b: Box3 | null): Box3 | null {
    if (!a) return b;
    if (!b) return a;
    return {
        min: { x: Math.min(a.min.x, b.min.x), y: Math.min(a.min.y, b.min.y), z: Math.min(a.min.z, b.min.z) },
        max: { x: Math.max(a.max.x, b.max.x), y: Math.max(a.max.y, b.max.y), z: Math.max(a.max.z, b.max.z) },
    };
}

/** @internal The box's eight corners, in no particular order. */
export function corners3(box: Box3): Vector3[] {
    const { min, max } = box;
    return [
        { x: min.x, y: min.y, z: min.z },
        { x: max.x, y: min.y, z: min.z },
        { x: min.x, y: max.y, z: min.z },
        { x: max.x, y: max.y, z: min.z },
        { x: min.x, y: min.y, z: max.z },
        { x: max.x, y: min.y, z: max.z },
        { x: min.x, y: max.y, z: max.z },
        { x: max.x, y: max.y, z: max.z },
    ];
}

/** `box` mapped through `m` and re-bounded: the AABB of the transformed AABB, not of the mesh (a rotated box's corner-bounds are larger than the shape), erring in the safe direction (see the module note). */
/** @internal */
export function transformBox3(box: Box3, m: Matrix4): Box3 {
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (const corner of corners3(box)) {
        const p = applyMatrix4(m, corner);
        if (p.x < minX) minX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.z < minZ) minZ = p.z;
        if (p.x > maxX) maxX = p.x;
        if (p.y > maxY) maxY = p.y;
        if (p.z > maxZ) maxZ = p.z;
    }
    return { min: { x: minX, y: minY, z: minZ }, max: { x: maxX, y: maxY, z: maxZ } };
}

/** @internal `box`, a geometry's own, with what `op` draws around it: half the width of a line in metres. */
export function drawnAround3(box: Box3, op: { readonly kind: string; readonly shape?: LineShape3D }): Box3 {
    if (op.kind !== "line" || op.shape?.weightUnit !== "m") return box;
    const half = op.shape.weight / 2, { min, max } = box;
    return { min: { x: min.x - half, y: min.y - half, z: min.z - half }, max: { x: max.x + half, y: max.y + half, z: max.z + half } };
}

/** The local-space bounds of a geometry descriptor, or `null` when it can't be measured from the descriptor alone (see the module note). */
export function geometryBounds3D(geometry: Geometry3D | undefined): Box3 | null {
    if (!geometry) return null;

    switch (geometry.type) {
        case "solid":
            return solidOf(geometry).bounds;

        // Raw vertex data — the one case that is a walk, because there is nothing
        // else to read it off.
        case "buffer":
            return geometry.bounds ?? bufferBounds3(geometry);

        // A derived geometry has its source's extent: an outline of a shape is
        // the same size as the shape.
        case "edges":
        case "wireframe":
            return geometryBounds3D(geometry.source);

        // Written by a program, so it is the author's to say.
        case "gpu":
            return geometry.bounds ?? null;

        // A callback that may read the clock can't be measured; one that says what it reads can.
        case "parametric":
            return geometry.changes ? geometryBounds3D(evaluateParametric(geometry)) : null;

        // Needs what this package hasn't got: a file off the network.
        case "modelGeometry":
        default:
            return null;
    }
}

/** Boxes of vertices already walked, by their array. */
const walked = new WeakMap<object, { readonly revision: number | undefined; readonly box: Box3 | null }>();

/** The box of a buffer's vertices, walked once for the same array and revision. */
function bufferBounds3({ position, revision }: BufferGeometry3D): Box3 | null {
    const known = walked.get(position);
    if (known && known.revision === revision) return known.box;
    const box = positionBounds3(position);
    walked.set(position, { revision, box });
    return box;
}

/** Boxes of placements already gone through, by their array: of what geometry's box, and together. */
const placed = new WeakMap<Instances3DInput, { readonly of: Box3; readonly box: Box3 | null }>();

/** @internal The box around a geometry whose own is `of`, at every one of `instances`. The same array is the same placements (`Graphics3D.instances`), so it is gone through once. */
export function instancesBox3(of: Box3, instances: Instances3DInput): Box3 | null {
    const known = placed.get(instances);
    if (known && sameBox3(known.of, of)) return known.box;
    let box: Box3 | null = null;
    for (const instance of placesOf3D(instances)) box = unionBox3(box, transformBox3(of, transformMatrix4(instance, null)));
    placed.set(instances, { of, box });
    return box;
}

const sameBox3 = (a: Box3, b: Box3): boolean => a === b || (["min", "max"] as const).every((end) => a[end].x === b[end].x && a[end].y === b[end].y && a[end].z === b[end].z);

/** Bounds of a flat `[x, y, z, …]` position buffer. */
function positionBounds3(position: ArrayLike<number>): Box3 | null {
    if (position.length < 3) return null;
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let i = 0; i + 2 < position.length; i += 3) {
        const x = position[i], y = position[i + 1], z = position[i + 2];
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (z < minZ) minZ = z;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
        if (z > maxZ) maxZ = z;
    }
    return { min: { x: minX, y: minY, z: minZ }, max: { x: maxX, y: maxY, z: maxZ } };
}
