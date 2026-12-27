import type { Geometry3D } from "./geometry";
import { applyMatrix4, type Matrix4 } from "./matrix4";
import { solidOf } from "./solid/solid";
import type { Vector3 } from "./vector3";

/**
 * Axis-aligned bounds for the 3D descriptors, for an editor to box a mesh it did not build.
 *
 * **Worked out, not sampled**: a solid's box comes from its steps' numbers, so nothing has to be built to ask for it.
 * It is never too small, but may be loose: a partial sweep counts as the full figure, and what is cut away still counts.
 *
 * **`null` means "no answer", not "empty"**: a loaded model file, a rasterized path, or a user callback that may read
 * the frame clock can't be measured here. The caller draws no box; a wrong box is worse than none.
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

/** The local-space bounds of a geometry descriptor, or `null` when it can't be measured from the descriptor alone (see the module note). */
export function geometryBounds3D(geometry: Geometry3D | undefined): Box3 | null {
    if (!geometry) return null;

    switch (geometry.type) {
        case "solid":
            return solidOf(geometry).bounds;

        // Raw vertex data — the one case that is a walk, because there is nothing
        // else to read it off.
        case "buffer":
            return geometry.bounds ?? positionBounds3(geometry.position);

        // A derived geometry has its source's extent: an outline of a shape is
        // the same size as the shape.
        case "edges":
        case "wireframe":
            return geometryBounds3D(geometry.source);

        // Written by a program, so it is the author's to say.
        case "gpu":
            return geometry.bounds ?? null;

        // Two that need what this package hasn't got: a callback that may read
        // the clock, and a file off the network.
        case "parametric":
        case "modelGeometry":
        default:
            return null;
    }
}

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
