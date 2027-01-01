/** Where a node that stands on something is, for another node that asks while its scene is still being recorded. */

import type { Node } from "@/components/trees/node/node";
import { Scene3D } from "@/render3d/scene3d";
import type { Transform3D } from "@/render3d/transform";
import { Node3D } from "./node3d";

/** Counts the renders of 3D components, one inside another too; 0 outside them. */
export let renderNow = 0;
let renders = 0;

/** Run a 3D component's `render`. */
export function reading(render: () => void): void {
    const outer = renderNow;
    renderNow = ++renders;
    try {
        render();
    } finally {
        renderNow = outer;
    }
}

const places = new WeakMap<Node, { render: number; of: ReadonlyMap<string, Transform3D> | null }>();

/** The transform of `node` once it is put on what it stands on, in a scene recorded for that. `null` within that recording: what it stands on may stand by the reader. */
export function settledPlace(node: Node3D): Transform3D | null {
    const holder = node._sceneHolder(), meshes = node._meshes3D();
    if (!meshes) return null;
    const known = places.get(holder);
    if (known && (known.of === null || (known.render === renderNow && renderNow !== 0))) return known.of?.get(node.id) ?? null;
    const now = { render: renderNow, of: null as ReadonlyMap<string, Transform3D> | null };
    places.set(holder, now);
    try {
        const scene = new Scene3D(), of = new Map<string, Transform3D>();
        for (const child of holder._allChildren) if (child instanceof Node3D) child.render(scene);
        for (const op of scene._settle(meshes).ops()) if (op.kind === "push" && op.transform?.key !== undefined) of.set(op.transform.key, op.transform);
        now.of = of;
        return of.get(node.id) ?? null;
    } finally {
        if (now.of === null || renderNow === 0) places.delete(holder);
    }
}
