// What a 3D scene drew, by the node and part it is of.

import { checkMaterialLayers3D, type DrawnMaterialPlace, type LitMaterial3D, type Material3D } from "@motionscript/core";
import { Doc } from "./doc";
import type { DrawnMaterials } from "./r3d/writer";

/** Where each layer of `material` that is drawn is in its list, bottom first. */
export const layersOf = (material: Material3D): readonly number[] => checkMaterialLayers3D((material as LitMaterial3D).layers).places;

/** What `place` is among what a scene drew, as the renderer names it; nothing where it isn't drawn. */
export function placeOf(drawn: ReadonlyMap<number, DrawnMaterials>, place: DrawnMaterialPlace): { made: Uint32Array; entry: number } {
    const made: number[] = [];
    let entry = 0;
    for (const [op, { node, materials }] of drawn) {
        if (node !== place.nodeId) continue;
        materials.forEach(({ part, material }, nth) => {
            if (part !== place.part) return;
            const at = place.layer === null ? 0 : layersOf(material).indexOf(place.layer) + 1;
            if (place.layer !== null && at === 0) return;
            entry = at;
            made.push(op, nth);
        });
    }
    return { made: Uint32Array.from(made), entry };
}

/** What `outlines` are round and how each looks, as `scene3d_outline` takes them. */
export function outlinesOf(drawn: ReadonlyMap<number, DrawnMaterials>, outlines: NonNullable<Doc["images"][number]["outlines3d"]>): [made: Uint32Array, counts: Uint32Array, styles: Float32Array] {
    const made: number[] = [], counts: number[] = [], styles: number[] = [];
    for (const { nodeIds, color, width, hidden, shade, grid } of outlines) {
        const round = new Set(nodeIds);
        const from = made.length;
        for (const [op, { node, materials }] of drawn) {
            if (round.has(node)) materials.forEach((_, nth) => made.push(op, nth));
        }
        counts.push((made.length - from) / 2);
        styles.push(...color, width, hidden, shade, grid);
    }
    return [Uint32Array.from(made), Uint32Array.from(counts), Float32Array.from(styles)];
}
