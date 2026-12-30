import type { Color } from "@/attributes/shape/fill/color/parser";
import { Node3D } from "@/components/trees/three/node3d";
import type { Node } from "@/components/trees/node/node";

/**
 * A line round nodes of a 3D scene, on the outside of the shape they make and dimmed where something stands in front.
 * Where the shape goes on past the picture, the line runs along the picture's edge. The host's, never the document's, so
 * nothing exported or captured has it.
 */
export interface NodeOutline {
    /** Structural paths of 3D nodes. Each is drawn round with everything in it, and all of them as one shape. */
    paths: readonly string[];
    color: Color;
    /** In frame px: a host that zooms divides by its zoom. */
    width: number;
    /** How much of the line is left where it is hidden, from 0 to 1. Defaults to 0.4. */
    hidden?: number;
    /** How dark the line's own edge is, from 0 to 1, so that it reads on any color. Defaults to 0.4. */
    shade?: number;
    /** Drapes a grid over them, its lines this far apart in the scene's units. For a shape with no outline in the picture. */
    grid?: number;
}

/** What a backend needs to draw a {@link NodeOutline}. */
export interface OutlineDraw {
    nodeIds: readonly string[];
    color: Color;
    width: number;
    hidden: number;
    shade: number;
    grid: number;
}

export function outlineDraw(outline: NodeOutline, nodeAt: (path: string) => Node | null | undefined): OutlineDraw | null {
    const nodeIds: string[] = [];
    const gather = (node: Node): void => {
        if (!(node instanceof Node3D)) return;
        nodeIds.push(node.id);
        node._allChildren.forEach(gather);
    };
    for (const path of outline.paths) {
        const node = nodeAt(path);
        if (node) gather(node);
    }
    if (nodeIds.length === 0) return null;
    return { nodeIds, color: outline.color, width: outline.width, hidden: outline.hidden ?? 0.4, shade: outline.shade ?? 0.4, grid: outline.grid ?? 0 };
}
