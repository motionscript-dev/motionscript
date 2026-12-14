import { describe, expect, it } from "vitest";

import type { Node2D } from "@/components/trees/2d/node2d";
import { Rect } from "@/components/builtins/geometry/geometry";
import { Text } from "@/components/builtins/text/text";
import { Canvas2D } from "@/components/trees/root/canvas2d-node";
import { attachScope } from "@/components/trees/node/node.fixtures";
import { FakeMeasureContext } from "@/runtime/runtime.fixtures";
import { nodeBox } from "@/runtime/node-picking";
import type { Vector2 } from "@/attributes/layout/vector2";

/**
 * Boxes read back centre-relative and y-up. In a freeform parent a node with a `transformOrigin` set is placed by that point: `x`/`y` say where it sits, so it
 * holds still while the box resizes, as an anchor point does in a design tool. With none set, and in a run, the box is
 * placed as before.
 */

const scope = new FakeMeasureContext();

function stage(child: Node2D, props: Record<string, unknown> = {}) {
    const root = new Canvas2D({ width: 800, height: 600, flow: "freeform", ...props } as never);
    root.attach(attachScope());
    root.add(child);
    root.layout({ x: 0, y: 0, width: 800, height: 600 }, scope);
    return root;
}

const relayout = (root: Canvas2D) => root.layout({ x: 0, y: 0, width: 800, height: 600 }, scope);

function expectAt(actual: Vector2, expected: Vector2) {
    expect(actual.x).toBeCloseTo(expected.x, 6);
    expect(actual.y).toBeCloseTo(expected.y, 6);
}

describe("a set transform origin is what x/y place", () => {
    it("puts the origin on x/y", () => {
        const node = new Rect({ width: 100, height: 60, fill: "red", x: 10, y: 20, transformOrigin: "topLeft" });
        stage(node);
        expectAt(nodeBox(node, "0").topLeft, { x: 10, y: 20 });
    });

    it("holds the origin still as the box resizes", () => {
        const node = new Rect({ width: 100, height: 60, fill: "red", transformOrigin: "centerLeft" });
        const root = stage(node);
        const before = nodeBox(node, "0");
        node.width = 260;
        node.height = 20;
        relayout(root);
        const after = nodeBox(node, "0");
        expectAt({ x: after.topLeft.x, y: after.center.y }, { x: before.topLeft.x, y: before.center.y });
        expect(after.topRight.x - after.topLeft.x).toBeCloseTo(260, 6);
    });

    it("holds a hugging text's origin as its text changes", () => {
        const node = new Text({ text: "Hi", fontSize: 40, transformOrigin: "centerRight" });
        const root = stage(node);
        const before = nodeBox(node, "0").topRight;
        node.text = "Hello there";
        relayout(root);
        expectAt(nodeBox(node, "0").topRight, before);
    });

    it("leaves a node with no origin set placed by its centre", () => {
        const node = new Rect({ width: 100, height: 60, fill: "red", x: 10, y: 20 });
        stage(node);
        expectAt(nodeBox(node, "0").center, { x: 10, y: 20 });
    });

    it("measures from the parent's alignment point when the parent aligns its children", () => {
        const node = new Rect({ width: 100, height: 60, fill: "red", transformOrigin: "center" });
        stage(node, { align: "topLeft" });
        expectAt(nodeBox(node, "0").center, { x: -400, y: 300 });
    });

    it("leaves a run to place the box", () => {
        const plain = new Rect({ width: 100, height: 60, fill: "red" });
        const anchored = new Rect({ width: 100, height: 60, fill: "red", transformOrigin: "bottomRight" });
        const row = new Rect({ flow: "horizontal", width: 400, height: 200, fill: "blue", children: [plain] } as never);
        const other = new Rect({ flow: "horizontal", width: 400, height: 200, fill: "blue", children: [anchored] } as never);
        stage(row);
        stage(other);
        expectAt(nodeBox(anchored, "0.0").center, nodeBox(plain, "0.0").center);
    });

    it("keeps the node where it is when a step points the origin elsewhere", () => {
        const node = new Rect({ width: 100, height: 60, fill: "red", x: 30, y: -40 });
        const root = stage(node);
        const before = nodeBox(node, "0");
        node.rotateTo({ data: { rotation: 0, pivot: "topLeft" }, duration: 1 })._stepper().seek(0);
        relayout(root);
        expectAt(nodeBox(node, "0").topLeft, before.topLeft);
        expectAt(nodeBox(node, "0").bottomRight, before.bottomRight);
    });

    it("lands a named point of the box on a step's alignment target", () => {
        const node = new Rect({ width: 100, height: 60, fill: "red" });
        const root = stage(node);
        node.to({ data: { topRight: { x: 50, y: 50 } } as never, duration: 1 })._stepper().seek(1);
        relayout(root);
        expectAt(nodeBox(node, "0").topRight, { x: 50, y: 50 });
    });
});
