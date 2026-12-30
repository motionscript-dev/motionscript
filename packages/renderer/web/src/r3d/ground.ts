// How low a scene's things reach before its clip moves any of them: what its ground lies under, so that it lies still.

import {
    drawnBox3D, evaluateParametric, forEachPlaced3D, geometryBounds3D, invert4, isLitMaterial3D, multiply4, resolveLitMaterial3D, transformBox3, transformMatrix4, unionBox3,
    type Box3, type Geometry3D, type LightingData3D, type Material3D, type Matrix4, type Scene3D, type ScatterOp3D, type VolumeMaterial3D,
} from "@motionscript/core";
import type { ModelFile } from "./gltf";
import { poseModel } from "./model";
import type { Drawn, Standing } from "./scattered";

/** What the encoder reads a scene with: a geometry as the buffers it is, and a loaded file; null for what isn't there yet. */
export interface Measuring {
    readonly geometry: (g: Geometry3D) => Geometry3D | null;
    readonly model: (src: string) => ModelFile | null;
    /** Where the copies of the `n`th scatter stand. */
    readonly scatter: (op: ScatterOp3D, parent: Matrix4, around: () => readonly Drawn[] | null, n: number) => Standing | null;
}

interface Thing {
    readonly box: Box3;
    /** Its own colour whatever the light, as a picture of a sky is, or a glow. */
    readonly glows: boolean;
    readonly inwards: boolean;
}

const known = new WeakMap<Scene3D, number | undefined>();

/** The lowest of what `rest` draws, less a sky around it; undefined where it draws nothing. */
export function lowestAtRest(rest: Scene3D, measuring: Measuring): number | undefined {
    if (known.has(rest)) return known.get(rest);
    const things: Thing[] = [], lighting = rest.lightingDescriptor();
    let whole = true;
    const measure = (given: Geometry3D): Box3 | null => {
        const g = measuring.geometry(given);
        if (!g) whole = false;
        return g && geometryBounds3D(g.type === "parametric" ? evaluateParametric(g) : g);
    };
    // What each node around draws, the outermost first, for what is scattered in it.
    const nodes: Drawn[][] = [[]], depth = (inside: readonly (string | undefined)[]) => inside.filter((id) => id !== undefined).length;
    let scatters = 0;
    const around = (world: Matrix4) => {
        const drew = [...nodes].reverse().find((n) => n.length > 0), back = drew && invert4(world);
        return back ? drew.map((d) => ({ of: d.of, at: multiply4(back, d.at) })) : null;
    };
    forEachPlaced3D(rest, (op, world, inside) => {
        nodes.length = depth(inside) + 1;
        if (op.kind === "scatter") {
            const at = scatters++, stands = measuring.scatter(op, world, () => around(world), at);
            if (!stands) { whole = false; return; }
            const to = stands.frame ? multiply4(world, stands.frame) : world;
            for (const { count, min, max } of stands.sets) {
                if (count > 0) things.push({ box: transformBox3({ min: { x: min[0], y: min[1], z: min[2] }, max: { x: max[0], y: max[1], z: max[2] } }, to), glows: false, inwards: false });
            }
            return;
        }
        if (op.kind === "model" || op.kind === "mesh") nodes[nodes.length - 1].push({ of: op.kind === "model" ? op : op.geometry, at: multiply4(world, transformMatrix4(op.transform, world)) });
        if (op.kind === "model") {
            const file = measuring.model(op.src);
            if (!file) whole = false;
            const at = multiply4(world, transformMatrix4(op.transform, world));
            for (const part of file ? poseModel(file, op.animation) : []) {
                const b = part.bounds;
                const own = b ? { min: { x: b[0], y: b[1], z: b[2] }, max: { x: b[3], y: b[4], z: b[5] } } : geometryBounds3D(part.primitive.geometry);
                for (let k = 0; own && k < part.matrices.length; k += 16) {
                    things.push({ box: transformBox3(own, multiply4(at, [...part.matrices.subarray(k, k + 16)] as unknown as Matrix4)), glows: false, inwards: false });
                }
            }
        } else {
            const looks = looksOf("material" in op ? op.material : undefined, lighting);
            // Ink and labels hang in the air: with no light on them and no shadow, nothing says they stand on anything.
            const box = looks.glows && "transform" in op && op.transform?.shadow === false ? null : drawnBox3D(op, world, measure);
            if (box) things.push({ box, ...looks });
        }
    }, (id, _, inside) => {
        if (id === undefined) return;
        nodes.length = depth(inside);
        nodes.push([]);
    });
    const solid = things.filter((t) => !t.glows).reduce<Box3 | null>((all, t) => unionBox3(all, t.box), null);
    let lowest: number | undefined;
    for (const { box, glows, inwards } of things) {
        if (!Number.isFinite(box.min.y) || (glows && (inwards || (solid && surrounds(box, solid))))) continue;
        lowest = Math.min(lowest ?? Infinity, box.min.y);
    }
    if (whole) known.set(rest, lowest);
    return lowest;
}

function looksOf(material: Material3D | VolumeMaterial3D | undefined, scene: LightingData3D | null): Pick<Thing, "glows" | "inwards"> {
    if (!material || material.type === "volume" || !isLitMaterial3D(material)) return { glows: false, inwards: false };
    const { lighting, emission, emissionStrength } = resolveLitMaterial3D(material, scene);
    return { glows: lighting.type === "unlit" || (emission !== undefined && emissionStrength > 0), inwards: material.faces === "back" };
}

/** Whether the middle of `inner` is inside `outer`. */
function surrounds(outer: Box3, inner: Box3): boolean {
    return (["x", "y", "z"] as const).every((axis) => {
        const middle = (inner.min[axis] + inner.max[axis]) / 2;
        return outer.min[axis] < middle && middle < outer.max[axis];
    });
}
