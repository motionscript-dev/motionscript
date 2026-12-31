import { drawnAround3, geometryBounds3D, transformBox3, unionBox3, type Box3 } from "./bounds3d";
import { placesOf3D } from "./copies";
import type { Geometry3D } from "./geometry";
import { identity4, multiply4, transformMatrix4, type Matrix4 } from "./matrix4";
import { scatterBounds3D } from "./scatter";
import type { Scene3D, Scene3DOp } from "./scene3d";
import type { Transform3D } from "./transform";
import type { Vector3 } from "./vector3";

/** Every op of a recorded scene but its scopes', or those of one `kind`, with where the space it is in stands. `inside` is the ids of the nodes around it, outermost first. */
export function forEachPlaced3D(scene: Scene3D, visit: (op: Exclude<Scene3DOp, { kind: "push" | "pop" }>, world: Matrix4, inside: readonly (string | undefined)[]) => void, enter?: (id: string | undefined, world: Matrix4, inside: readonly (string | undefined)[]) => void, kind?: Scene3DOp["kind"]): void {
    /** A scope's matrix, once something in it is asked for. */
    const stack: (Matrix4 | null)[] = [identity4()], scopes: (Transform3D | undefined)[] = [undefined];
    const inside: (string | undefined)[] = [];
    const world = (k: number): Matrix4 => {
        let at = stack[k];
        if (!at) {
            const parent = world(k - 1);
            stack[k] = at = multiply4(parent, transformMatrix4(scopes[k], parent));
        }
        return at;
    };
    for (const op of scene.ops()) {
        if (op.kind === "push") {
            stack.push(null);
            scopes.push(op.transform);
            inside.push(op.transform?.key as string | undefined);
            enter?.(op.transform?.key as string | undefined, world(stack.length - 1), inside);
        } else if (op.kind === "pop") {
            if (stack.length > 1) { stack.pop(); scopes.pop(); }
            inside.pop();
        } else if (kind === undefined || op.kind === kind) visit(op, world(stack.length - 1), inside);
    }
}

/** The box around what `op` draws, `null` where it can't be measured. `measure` is what says how large a geometry is. */
export function drawnBox3D(op: Scene3DOp, world: Matrix4, measure: (geometry: Geometry3D) => Box3 | null = geometryBounds3D): Box3 | null {
    if (op.kind === "scatter") {
        const box = scatterBounds3D(op, measure);
        return box && transformBox3(box, world);
    }
    if (!("geometry" in op)) return null;
    const own = measure(op.geometry);
    if (!own) return null;
    const at = multiply4(world, transformMatrix4(op.transform, world));
    const each = op.kind === "instances" ? placesOf3D(op.instances).map((t) => multiply4(at, transformMatrix4(t, null))) : [at];
    return each.reduce<Box3 | null>((box, m) => unionBox3(box, transformBox3(drawnAround3(own, op), m)), null);
}

/** Where the node `id` is in a recorded scene: the middle of what it and its children draw, or its own origin where that can't be measured (a model, a light). `null` where the scene has no such node. */
export function nodePlace3D(scene: Scene3D, id: string): Vector3 | null {
    let origin: Vector3 | null = null;
    let box: Box3 | null = null;
    forEachPlaced3D(scene, (op, world, inside) => {
        if (inside.includes(id)) box = unionBox3(box, drawnBox3D(op, world));
    }, (node, world) => {
        if (node === id) origin ??= { x: world[12], y: world[13], z: world[14] };
    });
    const all = box as Box3 | null;
    if (!all) return origin;
    return { x: (all.min.x + all.max.x) / 2, y: (all.min.y + all.max.y) / 2, z: (all.min.z + all.max.z) / 2 };
}
