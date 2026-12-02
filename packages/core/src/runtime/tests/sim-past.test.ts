import { describe, expect, it } from "vitest";
import { component3d } from "@/components/factory/component3d";
import { Types } from "@/components/factory/types";
import type { Node } from "@/components/trees/node/node";
import { Registry } from "@/document/registry";
import type { CompositionDocument } from "@/document/types";
import { observeSlots } from "@/props/observer";
import { Mat } from "@/render3d/builders";
import { Gpu } from "@/render3d/gpu";
import { Graphics3D } from "@/render3d/graphics3d";
import type { Scene3D, Scene3DOp } from "@/render3d/scene3d";
import type { StateEvaluator } from "@/runtime/state-evaluator";
import { comp, evaluatorFor, node, project, track, type Step } from "@/runtime/document.fixtures";
import { ClipInstance } from "@/runtime/clip-instance";

const KERNEL = "@compute fn k() {}";

/** A cube of smoke: each `heat` and `x` reaches its simulation, `size` does not. */
const Smoke = component3d({
    key: "smoke",
    state: { heat: Types.number(1), wind: Types.number(0), size: Types.number(1), pulse: Types.boolean(false) },
    render: (ctx, s) => {
        const sim = Gpu.sim({
            step: 0.05,
            textures: { dye: Gpu.grid([4, 4, 4]) },
            uniforms: { heat: s.heat, ...(s.pulse ? { at: ctx.time.total } : {}) },
            passes: [Gpu.kernel(KERNEL, { over: "dye", uniforms: { wind: s.wind } })],
        });
        ctx.draw(new Graphics3D().volume({ width: s.size, material: Mat.volume("fn medium(in: VolumeIn) -> Medium {}", { textures: { dye: sim.textures.dye } }) }));
    },
});

const registry = () => new Registry({ nodes: { smoke: Smoke as never } });

function doc(steps: readonly Step[], smoke: Record<string, unknown> = {}, span: Record<string, number> = {}): CompositionDocument {
    return comp([
        node("view", "canvas3d", { width: 100, height: 100 }),
        { ...node("smoke", "smoke", smoke, "view"), ...span },
    ], steps, 4);
}

function open(clip: CompositionDocument): StateEvaluator {
    return evaluatorFor(project([track("a", clip)]), { registry: registry() });
}

type Viewport = Node & { _scene3D(): Scene3D };
const sceneAt = (evaluator: StateEvaluator, frame: number): Scene3D => {
    evaluator.stateAt(frame);
    return (evaluator.currentCanvas!._allChildren[0] as Viewport)._scene3D();
};
const valuesAt = (evaluator: StateEvaluator, frame: number) => sceneAt(evaluator, frame).sims()[0].track.values;
const timeIn = (scene: Scene3D, id: string) =>
    scene.ops().find((op): op is Extract<Scene3DOp, { kind: "push" }> => op.kind === "push" && op.transform?.key === id)!.transform!.time;

const rising: Step[] = [{ target: "smoke", args: { heat: 11 }, duration: 1, easing: { kind: "linear" } }];

describe("recorded time", () => {
    const late = { startAt: 0.5, endAt: 3 };

    it("is the node's seconds into its span, however the frame was reached", () => {
        for (const steps of [[], [0.6, ...rising]] as Step[][]) {
            expect(timeIn(sceneAt(open(doc(steps, {}, late)), 10), "smoke")).toBeCloseTo(0.5);
            const played = open(doc(steps, {}, late));
            for (const frame of [5, 6, 25, 10]) played.stateAt(frame);
            expect(timeIn(sceneAt(played, 10), "smoke")).toBeCloseTo(0.5);
        }
    });

    it("is the viewport's own for the scene, and every descendant's nearest row's", () => {
        const clip = comp([
            { ...node("view", "canvas3d", { width: 100, height: 100 }), startAt: 1, endAt: 4 },
            node("group", "group3d", {}, "view"),
            { ...node("box", "box3d", {}, "group"), startAt: 1.5, endAt: 4 },
        ], [], 4);
        const evaluator = open(clip);
        evaluator.stateAt(20);
        const scene = (evaluator.currentCanvas!._allChildren[0] as Viewport)._scene3D();
        expect(scene.elapsed).toBeCloseTo(1);
        expect(timeIn(scene, "group")).toBeCloseTo(1);
        expect(timeIn(scene, "box")).toBeCloseTo(0.5);
    });

    it("follows a span a patch moved", () => {
        const evaluator = open(doc([], {}, late));
        evaluator.stateAt(10);
        evaluator.setProject(project([track("a", doc([], {}, { startAt: 0.2, endAt: 3 }))]));
        expect(timeIn(sceneAt(evaluator, 10), "smoke")).toBeCloseTo(0.8);
    });

    it("is no read of the clock", () => {
        const evaluator = open(doc([]));
        evaluator.stateAt(3);
        let clocks = 0;
        observeSlots({ read: () => { }, write: () => { }, clock: () => { clocks++; } }, () => {
            (evaluator.currentCanvas!._allChildren[0] as Viewport)._scene3D();
        });
        expect(clocks).toBe(0);
    });
});

describe("simulation uniforms", () => {
    it("are one entry while nothing drives them, with the values as they stand", () => {
        const evaluator = open(doc([{ target: "smoke", args: { x: 5 }, duration: 1 }], { heat: 3 }));
        expect(valuesAt(evaluator, 8)).toEqual([{ heat: 3, "0.wind": 0 }]);
    });

    it("cost no evaluation while nothing drives them", () => {
        const built: unknown[] = [];
        const build = ClipInstance.prototype.build;
        ClipInstance.prototype.build = function (...args) {
            built.push(this);
            return build.apply(this, args);
        };
        try {
            valuesAt(open(doc([{ target: "smoke", args: { x: 5 }, duration: 1 }])), 8);
            expect(built).toHaveLength(1);
            valuesAt(open(doc(rising)), 8);
            expect(built).toHaveLength(3);
        } finally {
            ClipInstance.prototype.build = build;
        }
    });

    it("are each step's own once a tween drives them, between frames too", () => {
        // 10 fps and 20 steps a second: every other step falls between two frames.
        const values = valuesAt(open(doc(rising)), 4);
        expect(values).toHaveLength(9);
        values.forEach((value, k) => expect(value.heat, `step ${k}`).toBeCloseTo(1 + 10 * k * 0.05));
    });

    it("are a pass's own under its index", () => {
        const values = valuesAt(open(doc([{ target: "smoke", args: { wind: 4 }, duration: 1, easing: { kind: "linear" } }])), 5);
        expect(values.map((value) => value["0.wind"])).toEqual(values.map((_, k) => expect.closeTo(k * 0.2)));
    });

    it("are the same by a cold jump, by playing and by scrubbing back", () => {
        const cold = valuesAt(open(doc(rising)), 7);
        const played = open(doc(rising));
        for (let frame = 0; frame < 7; frame++) valuesAt(played, frame);
        expect(valuesAt(played, 7)).toEqual(cold);
        const back = open(doc(rising));
        valuesAt(back, 30);
        expect(valuesAt(back, 7)).toEqual(cold);
        // A longer history begins with the shorter one.
        expect(valuesAt(back, 30).slice(0, cold.length)).toEqual(cold);
    });

    it("stay one entry until the step that first differs", () => {
        const evaluator = open(doc([1, ...rising]));
        expect(valuesAt(evaluator, 9)).toHaveLength(1);
        expect(valuesAt(evaluator, 12)).toHaveLength(25);
    });

    it("are one entry when what is driven never reaches them", () => {
        const evaluator = open(doc([{ target: "smoke", args: { size: 5 }, duration: 1 }]));
        expect(valuesAt(evaluator, 8)).toHaveLength(1);
    });

    it("count from the node's own start, on a frame or between two", () => {
        for (const startAt of [0.5, 0.53]) {
            const values = valuesAt(open(doc([1, ...rising], {}, { startAt, endAt: 4 })), 20);
            const last = Math.floor((2 - startAt) / 0.05 + 1e-9);
            expect(values).toHaveLength(last + 1);
            expect(values[0].heat).toBe(1);
            expect(values[last].heat).toBeCloseTo(1 + 10 * Math.min(1, startAt + last * 0.05 - 1));
        }
    });

    it("read the clock where a render does", () => {
        const values = valuesAt(open(doc([], { pulse: true })), 4);
        expect(values.map((value) => value.at)).toEqual(values.map((_, k) => expect.closeTo(k * 0.05)));
    });

    it("are the document's, not what an editor wrote on the live node", () => {
        const evaluator = open(doc(rising));
        sceneAt(evaluator, 4);
        (evaluator.currentCanvas!._allChildren[0]._allChildren[0] as unknown as { heat: number }).heat = 99;
        const scene = (evaluator.currentCanvas!._allChildren[0] as Viewport)._scene3D();
        expect(scene.sims()[0].track.values.at(-1)!.heat).toBeCloseTo(5);
    });

    it("are read again after the document changes", () => {
        const evaluator = open(doc(rising));
        expect(valuesAt(evaluator, 10).at(-1)!.heat).toBeCloseTo(11);
        evaluator.setProject(project([track("a", doc([{ target: "smoke", args: { heat: 21 }, duration: 1, easing: { kind: "linear" } }]))]));
        expect(valuesAt(evaluator, 10).at(-1)!.heat).toBeCloseTo(21);
    });

    it("leave the drawn tree where it was", () => {
        const evaluator = open(doc(rising));
        sceneAt(evaluator, 4).sims();
        const smoke = evaluator.currentCanvas!._allChildren[0]._allChildren[0] as Node & { heat: number };
        expect(smoke.heat).toBeCloseTo(5);
        expect(smoke.time.total).toBeCloseTo(0.4);
    });
});
