import { describe, expect, it } from "vitest";

import { Node2D } from "@/components/trees/2d/node2d";
import { Rect } from "@/components/builtins/geometry/geometry";
import { Canvas2D } from "@/components/trees/root/canvas2d-node";
import { NullRenderContext } from "@/render/null-render-context";
import {
    applyToPoint, nodeLocalMatrix, nodeProjectedMatrix, NO_PROJECTION_3D, type Projection3D,
} from "@/attributes/layout/matrix2d";
import { nodeSpaceMatrix } from "@/attributes/layout/space3d";
import type { TransformState } from "@/render/descriptors/transform";
import type { RenderContext2D } from "@/render/render-context2d";
import { attachScope, attached } from "@/components/trees/node/node.fixtures";
import { FakeMeasureContext } from "@/runtime/runtime.fixtures";
import { nodeBox, pickNode } from "@/runtime/node-picking";

/** `scaleX`/`scaleY`: a stretch on top of `scale`, in the node's own axes, that the geometry follows as the paint does. */

const scope = new FakeMeasureContext();

class Tile extends Node2D {
    constructor(props?: any) {
        super(props ?? {});
    }
    place(rect: { x: number; y: number; width: number; height: number }): this {
        this.layout(rect, scope);
        return this;
    }
}

class RecordingContext extends NullRenderContext {
    readonly states: Partial<TransformState>[] = [];
    override transform(state: Partial<TransformState>): RenderContext2D {
        this.states.push({ ...state });
        return super.transform(state);
    }
}

function closeTo(actual: number, expected: number, eps = 1e-9): void {
    expect(Math.abs(actual - expected)).toBeLessThanOrEqual(eps);
}

const p3 = (over: Partial<Projection3D> = {}): Projection3D => ({ ...NO_PROJECTION_3D, ...over });

describe("stretch — the matrix", () => {
    it("is the unstretched matrix at 1 × 1", () => {
        expect(nodeLocalMatrix(40, -25, 37, 2.5, 12, -8, 1, 1)).toEqual(nodeLocalMatrix(40, -25, 37, 2.5, 12, -8));
    });

    it("multiplies into scale along the node's own axes, before the turn", () => {
        // 90° clockwise: the node's x axis points down the canvas, so a stretch in x lengthens the vertical.
        const m = nodeLocalMatrix(0, 0, 90, 2, 0, 0, 3, 0.5);
        const x = applyToPoint(m, { x: 1, y: 0 });
        const y = applyToPoint(m, { x: 0, y: 1 });
        closeTo(x.x, 0);
        closeTo(x.y, 6);
        closeTo(y.x, -1);
        closeTo(y.y, 0);
    });

    it("keeps the pivot where it is", () => {
        const m = nodeLocalMatrix(10, 20, 30, 1.5, 7, -4, 2, 0.25);
        const p = applyToPoint(m, { x: 7, y: -4 });
        closeTo(p.x, 17);
        closeTo(p.y, 16);
    });

    it("reaches the projected matrix the same way, mirrors included", () => {
        const flat = nodeProjectedMatrix(5, 6, 20, 1.2, 3, 4, p3(), 1.5, 0.75);
        expect(flat).toEqual(nodeLocalMatrix(5, 6, 20, 1.2, 3, 4, 1.5, 0.75));
        const mirrored = nodeProjectedMatrix(0, 0, 0, 1, 0, 0, p3({ flipHorizontal: true }), 2, 3);
        const p = applyToPoint(mirrored, { x: 1, y: 1 });
        closeTo(p.x, -2);
        closeTo(p.y, 3);
    });

    it("stretches a space node in its plane and leaves its depth to scale alone", () => {
        const m = nodeSpaceMatrix(0, 0, 0, 2, 0, 0, p3({ rotationX: 90 }), 3, 5);
        // Turned flat by rotationX, the node's y axis now points along z: only the uniform 2 carries over.
        closeTo(Math.hypot(m[0], m[4], m[8]), 6);
        closeTo(Math.hypot(m[1], m[5], m[9]), 10);
        closeTo(Math.hypot(m[2], m[6], m[10]), 2);
    });
});

describe("stretch — the node", () => {
    it("defaults to 1 × 1", () => {
        const n = new Tile();
        expect(n.scaleX).toBe(1);
        expect(n.scaleY).toBe(1);
    });

    it("stretches the box that global reports, without a new layout", () => {
        const n = new Tile({ scale: 2, scaleX: 1.5, scaleY: 0.5 }).place({ x: 0, y: 0, width: 100, height: 40 });
        closeTo(n.global.topRight.x, 150);
        closeTo(n.global.topRight.y, 20);
        expect(n.layoutBounds.width).toBe(100);
        expect(n.global.scale).toBe(2);
        closeTo(n.global.scaleX, 3);
        closeTo(n.global.scaleY, 1);
    });

    it("folds a parent's stretch into a turned child's axes", () => {
        const parent = new Tile({ scaleX: 2 });
        const child = new Tile({ rotation: 90 });
        parent.add(child);
        parent.place({ x: 0, y: 0, width: 200, height: 200 });
        child.place({ x: 0, y: 0, width: 10, height: 10 });
        // The child's x axis runs down the parent's unstretched y, its y axis along the stretched x.
        closeTo(child.global.scaleX, 1);
        closeTo(child.global.scaleY, 2);
    });

    it("sends the renderer a matrix only once stretched", () => {
        const plain = attached(new Rect({ width: 40, height: 40, rotation: 30, scale: 2 }));
        plain.layout({ x: 0, y: 0, width: 100, height: 100 }, scope as never);
        const a = new RecordingContext();
        plain.render(a);
        expect(a.states[0].matrix).toBeUndefined();

        const node = new Rect({ width: 40, height: 40, rotation: 30, scale: 2, scaleX: 1.5 });
        node.attach(attachScope());
        node.layout({ x: 0, y: 0, width: 100, height: 100 }, scope as never);
        const b = new RecordingContext();
        node.render(b);
        // The geometry is stretched too, so paint and picking agree.
        expect(b.states[0].matrix).toEqual(node._localMatrix());
    });

    it("picks and boxes the stretched outline", () => {
        const root = new Canvas2D({});
        const child = new Tile({ scaleX: 3 });
        root.add(child);
        root.layout({ x: 0, y: 0, width: 800, height: 600 }, scope);
        child.layout({ x: 0, y: 0, width: 40, height: 20 }, scope);

        expect(pickNode(root, { x: 50, y: 0 })?.path).toBe("0");
        expect(pickNode(root, { x: 70, y: 0 })).toBeNull();
        const box = nodeBox(child, "0");
        closeTo(box.topRight.x, 60);
        closeTo(box.scaleX, 3);
        closeTo(box.scaleY, 1);
        expect(box.scale).toBe(1);
    });

    it("animates the stretch with scaleTo, about the command's pivot", () => {
        const node = attached(new Rect({ width: 100, height: 50 }));
        node.layout({ x: 0, y: 0, width: 100, height: 50 }, scope as never);
        const cmd = node.scaleTo({ data: { scaleX: 2, scaleY: 0.5, pivot: "bottomCenter" }, duration: 1 });
        cmd._stepper().seek(1);

        expect(node.scale).toBe(1);
        closeTo(node.scaleX, 2);
        closeTo(node.scaleY, 0.5);
        // Squashed onto its bottom edge, which stays put.
        closeTo(node.global.bottomCenter.y, -25);
        closeTo(node.global.topCenter.y, 0);
    });
});
