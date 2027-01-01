import { describe, expect, it } from "vitest";
import { component3d } from "@/components/factory/component3d";
import type { Node } from "@/components/trees/node/node";
import { Registry } from "@/document/registry";
import type { CompositionDocument } from "@/document/types";
import { Mat } from "@/render3d/builders";
import type { BufferGeometry3D } from "@/render3d/geometry";
import { Gpu } from "@/render3d/gpu";
import { Graphics3D } from "@/render3d/graphics3d";
import { Scene3D } from "@/render3d/scene3d";
import { SURFACE_PLACE } from "@/render3d/surfaces3d";
import { ClipInstance } from "@/runtime/clip-instance";
import { comp, evaluatorFor, node, project, track, type Step } from "@/runtime/document.fixtures";
import type { StateEvaluator } from "@/runtime/state-evaluator";

const TRIANGLE: BufferGeometry3D = { type: "buffer", position: [0, 0, 0, 1, 0, 0, 0, 1, 0] };
const Ball = component3d({
    key: "ball", state: {},
    render: (ctx) => {
        const roll = Gpu.sim({ step: 0.05, buffers: { at: Gpu.buffer({ type: "vec4f", count: 1 }) }, inputs: { surfaces: { land: { node: "land" } } }, passes: [Gpu.kernel("@compute @workgroup_size(1) fn k() {}", { over: "at" })] });
        ctx.draw(new Graphics3D().mesh(TRIANGLE, { material: Mat.shader("fn shade(in: SurfaceIn) -> vec4f { return vec4f(1.0); }", { buffers: { at: roll.buffers.at } }) }));
    },
});
const clip = (steps: readonly Step[], land: object = {}): CompositionDocument => comp([
    node("view", "canvas3d", { width: 100, height: 100 }),
    { ...node("land", "mesh3d", { geometry: TRIANGLE, fill: "#fff" }, "view"), ...land },
    node("ball", "ball", {}, "view"),
    node("other", "group3d", {}, "view"),
], steps, 4);
const open = (doc: CompositionDocument) => evaluatorFor(project([track("a", doc)]), { registry: new Registry({ nodes: { ball: Ball as never } }) });
const trackAt = (evaluator: StateEvaluator, frame: number) => {
    evaluator.stateAt(frame);
    return (evaluator.currentCanvas!._allChildren[0] as Node & { _scene3D(): Scene3D })._scene3D().sims()[0]!.track;
};
const heights = (t: ReturnType<typeof trackAt>) => t.values.map((v) => (v[`${SURFACE_PLACE}land`] as number[] | undefined)?.[7]);
const move = (target: string, args: object): Step => ({ target, args, duration: 1, easing: { kind: "linear" } }) as Step;

describe("a surface a simulation asks about", () => {
    it("has the place each step had, however the frame was reached", () => {
        const jumped = trackAt(open(clip([move("land", { y: 1 })])), 10);
        const all = heights(jumped);
        expect(all).toHaveLength(21);
        all.forEach((y, k) => expect(y).toBeCloseTo(k * 0.05, 6));
        const played = open(clip([move("land", { y: 1 })]));
        for (const f of [3, 12, 1, 7]) trackAt(played, f);
        expect(trackAt(played, 10)).toEqual(jumped);
        expect(jumped.reshaped).toEqual([]);
    });

    it("costs no evaluation while it holds still, whatever else moves", () => {
        const build = ClipInstance.prototype.build;
        let built = 0;
        ClipInstance.prototype.build = function (...args) { built++; return build.apply(this, args); };
        try {
            const evaluator = open(clip([move("other", { y: 1 })]));
            expect(heights(trackAt(evaluator, 10))).toEqual([0]);
            expect(built).toBe(1);
        } finally { ClipInstance.prototype.build = build; }
    });

    it("keeps the shape it had first, and says that it had another", () => {
        const t = trackAt(open(clip([move("land", { scale: 3 })])), 10);
        expect(t.reshaped).toEqual(["land"]);
        expect(t.surfaces![0]!.pieces[0]!.at[0]).toBe(1);
    });

    it("may be a node that isn't shown", () => {
        const hidden = clip([]), land = hidden.nodes.find((n) => n.id === "land")!;
        const t = trackAt(open({ ...hidden, nodes: hidden.nodes.map((n) => n === land ? { ...n, props: { ...n.props, visible: false } } : n) }), 3);
        expect(t.surfaces![0]!.problem).toBeUndefined();
        expect(t.surfaces![0]!.pieces).toHaveLength(1);
    });

    it("is there only while its node is", () => {
        const all = heights(trackAt(open(clip([], { startAt: 0.5, endAt: 1 })), 20));
        expect(all.slice(0, 11).every((y) => y === undefined || y === 0)).toBe(true);
        expect([all[2], all[15], all[30]]).toEqual([undefined, 0, undefined]);
    });
});
