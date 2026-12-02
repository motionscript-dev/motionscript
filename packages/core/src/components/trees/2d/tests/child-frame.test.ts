import { describe, expect, it } from "vitest";

import { Rect } from "@/components/builtins/geometry/geometry";
import { Canvas2D } from "@/components/trees/root/canvas2d-node";
import { attachScope } from "@/components/trees/node/node.fixtures";
import { FakeMeasureContext } from "@/runtime/runtime.fixtures";
import { childFramePointAt, nodeBox } from "@/runtime/node-picking";

const scope = new FakeMeasureContext();
const POINT = { x: 130, y: -45 };

/** Where a child given the answer is drawn, under a stage and a parent of these props. */
function drawnAt(stageProps: Record<string, unknown>, parentProps: Record<string, unknown> | null) {
    const stage = new Canvas2D({ width: 800, height: 600, flow: "freeform", align: { x: 0, y: 0 }, ...stageProps } as never);
    const parent = parentProps && new Rect({ width: 400, height: 300, flow: "freeform", align: { x: 0, y: 0 }, ...parentProps } as never);
    if (parent) stage.add(parent);
    const child = new Rect({ width: 40, height: 20 } as never);
    (parent ?? stage).add(child);
    stage.attach(attachScope());
    stage.layout({ x: 0, y: 0, width: 800, height: 600 }, scope);
    const at = childFramePointAt(stage, parent ? "0" : "", POINT)!;
    child.x = at.x;
    child.y = at.y;
    stage.layout({ x: 0, y: 0, width: 800, height: 600 }, scope);
    return nodeBox(child, parent ? "0.0" : "0").center;
}

describe("childFramePointAt", () => {
    it.each([
        ["the stage", {}, null],
        ["a zoomed, turned and moved camera", { zoom: 1.7, heading: 25, lookAt: { x: 60, y: -20 } }, null],
        ["a turned, scaled and moved parent", {}, { x: 70, y: 30, rotation: 40, scale: 1.5 }],
        ["such a parent under such a camera", { zoom: 0.6, heading: -15, lookAt: { x: -30, y: 50 } }, { x: 70, y: 30, rotation: 40, scale: 1.5 }],
    ])("places a child under the point on %s", (_name, stage, parent) => {
        const centre = drawnAt(stage, parent);
        expect(centre.x).toBeCloseTo(POINT.x, 4);
        expect(centre.y).toBeCloseTo(POINT.y, 4);
    });

    it("is null for a path that names no node", () => {
        const stage = new Canvas2D({ width: 800, height: 600 } as never);
        stage.attach(attachScope());
        stage.layout({ x: 0, y: 0, width: 800, height: 600 }, scope);
        expect(childFramePointAt(stage, "4", POINT)).toBeNull();
    });
});
