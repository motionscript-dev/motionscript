import { geometryBounds3D, transformBox3, unionBox3, type Box3 } from "./bounds3d";
import { identity4, multiply4, transformMatrix4, type Matrix4 } from "./matrix4";
import type { Scene3D } from "./scene3d";
import type { Vector3 } from "./vector3";

/** Where the node `id` is in a recorded scene: the middle of what it and its children draw, or its own origin where that can't be measured (a model, a light). `null` where the scene has no such node. */
export function nodePlace3D(scene: Scene3D, id: string): Vector3 | null {
    const stack: Matrix4[] = [identity4()];
    let inside = -1;
    let origin: Vector3 | null = null;
    let box: Box3 | null = null;
    for (const op of scene.ops()) {
        const parent = stack[stack.length - 1];
        if (op.kind === "push") {
            const matrix = multiply4(parent, transformMatrix4(op.transform, parent));
            stack.push(matrix);
            if (origin === null && op.transform?.key === id) {
                inside = stack.length;
                origin = { x: matrix[12], y: matrix[13], z: matrix[14] };
            }
        } else if (op.kind === "pop") {
            if (stack.length === inside) break;
            if (stack.length > 1) stack.pop();
        } else if (inside > 0 && "geometry" in op) {
            const own = geometryBounds3D(op.geometry);
            if (!own) continue;
            const world = multiply4(parent, transformMatrix4(op.transform, parent));
            const each = op.kind === "instances" ? op.instances.map((t) => multiply4(world, transformMatrix4(t, null))) : [world];
            for (const m of each) box = unionBox3(box, transformBox3(own, m));
        }
    }
    if (!box) return origin;
    return { x: (box.min.x + box.max.x) / 2, y: (box.min.y + box.max.y) / 2, z: (box.min.z + box.max.z) / 2 };
}
