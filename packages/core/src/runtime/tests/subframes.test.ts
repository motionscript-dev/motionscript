import { describe, expect, it } from "vitest";
import type { Node2D } from "@/components/trees/2d/node2d";
import type { NodeRenderState } from "@/render/render-context2d";
import { Effects } from "@/attributes/shape/effects/chain";
import {
    DEFAULT_SHUTTER_SAMPLES, halton, motionBlurShutter, resolveSampling, shutterOffset, subframeSamples,
} from "@/runtime/subframes";
import { comp, evaluatorFor, node, probeRegistry, project, track, type CommandStep } from "@/runtime/document.fixtures";
import { FakeRenderContext } from "@/runtime/runtime.fixtures";
import type { MotionBlurEffect } from "@/attributes/shape/effects/implementations/motion-blur";

describe("the sample sequence", () => {
    it("is the same every time it is asked for", () => {
        expect(subframeSamples(16)).toEqual(subframeSamples(16));
        expect(JSON.stringify(subframeSamples(64))).toBe(JSON.stringify(subframeSamples(64)));
    });

    it("is the radical inverse in each base", () => {
        expect([1, 2, 3, 4].map((i) => halton(i, 2))).toEqual([0.5, 0.25, 0.75, 0.125]);
        expect([1, 2, 3, 4].map((i) => halton(i, 3))).toEqual([1 / 3, 2 / 3, 1 / 9, 4 / 9]);
    });

    it("is the frame as drawn once when there is one sample", () => {
        expect(subframeSamples(1)).toEqual([{ shutter: 0.5, jitterX: 0, jitterY: 0, lensX: 0, lensY: 0, lightX: 0, lightY: 0 }]);
    });

    it("steps through the shutter evenly, and stays inside a pixel, the lens and the light", () => {
        const samples = subframeSamples(32);
        expect(samples.map((s) => s.shutter)).toEqual(samples.map((_, i) => (i + 0.5) / 32));
        for (const s of samples) {
            expect(Math.abs(s.jitterX)).toBeLessThanOrEqual(0.5);
            expect(Math.abs(s.jitterY)).toBeLessThanOrEqual(0.5);
            expect(Math.hypot(s.lensX, s.lensY)).toBeLessThanOrEqual(1 + 1e-9);
            expect(Math.abs(s.lightX)).toBeLessThanOrEqual(1);
            expect(Math.abs(s.lightY)).toBeLessThanOrEqual(1);
        }
    });

    it("covers a pixel evenly: every sixteenth of it gets its share of the samples, give or take one", () => {
        for (const count of [16, 64]) {
            const cells = new Array<number>(16).fill(0);
            for (const s of subframeSamples(count)) cells[Math.floor((s.jitterX + 0.5) * 4) + 4 * Math.floor((s.jitterY + 0.5) * 4)]++;
            for (const n of cells) expect(Math.abs(n - count / 16)).toBeLessThanOrEqual(1);
        }
    });
});

describe("the shutter", () => {
    const open = (phase: number) => ({ angle: 180, phase });

    it("straddles, trails or leads the frame by its phase", () => {
        expect([0, 1].map((u) => shutterOffset(u, open(0)))).toEqual([-0.25, 0.25]);
        expect([0, 1].map((u) => shutterOffset(u, open(-1)))).toEqual([-0.5, 0]);
        expect([0, 1].map((u) => shutterOffset(u, open(1)))).toEqual([0, 0.5]);
    });

    it("spans a whole frame at 360°", () => {
        expect(shutterOffset(1, { angle: 360, phase: 0 }) - shutterOffset(0, { angle: 360, phase: 0 })).toBe(1);
    });

    it("reads a motion blur's length as percent of a full frame, times its strength", () => {
        const blur = (over: Partial<MotionBlurEffect>) => ({ ...Effects.motionBlur().list[0], ...over }) as MotionBlurEffect;
        expect(motionBlurShutter(blur({ length: 50 }))).toEqual({ angle: 180, phase: 0 });
        expect(motionBlurShutter(blur({ length: 100, strength: 0.5, alignment: "behind" }))).toEqual({ angle: 180, phase: -1 });
        expect(motionBlurShutter(blur({ length: 0 }))).toBeNull();
        // One axis can't be sampled through time: it keeps its streak.
        expect(motionBlurShutter(blur({ axis: "x" }))).toBeNull();
    });

    it("defaults to one sample and no scene-wide shutter, and refuses nonsense", () => {
        expect(resolveSampling(undefined)).toEqual({ samples: 1, shutter: null });
        expect(resolveSampling({ samples: 16, shutter: true })).toEqual({ samples: 16, shutter: { angle: 180, phase: 0 } });
        expect(resolveSampling({ samples: 8, shutter: true, shutterAngle: 90 }).shutter).toEqual({ angle: 90, phase: 0 });
        expect(resolveSampling({ shutter: true }).samples).toBe(DEFAULT_SHUTTER_SAMPLES);
        expect(() => resolveSampling({ samples: 0 })).toThrow(RangeError);
        expect(() => resolveSampling({ samples: 16, shutterAngle: -1 })).toThrow(RangeError);
    });
});

const probe = (id = "p", props: Record<string, unknown> = {}) => node(id, "probe", { width: 10, height: 10, key: id, ...props });
const slide = (target: string, x: number, duration: number): CommandStep => ({ target, args: { x }, duration, easing: { kind: "linear" } });

class MotionPass extends FakeRenderContext {
    readonly velocity = new Map<string, number>();

    override begin(state: NodeRenderState): void {
        this.velocity.set(state.id, state.velocity.x);
        super.begin(state);
    }
}

describe("StateEvaluator – subframes", () => {
    /** The probe slides x 0 → 100 over a second at 10 fps; a second probe appears at 0.5 s. */
    function sliding() {
        const { registry } = probeRegistry();
        const clip = comp([probe(), { ...probe("late"), startAt: 0.5 }], [slide("p", 100, 1), 0.5]);
        return evaluatorFor(project([track("a", clip)]), { registry });
    }
    const probeIn = (evaluator: ReturnType<typeof sliding>, key = "p") =>
        evaluator.currentCanvas!.children.find((c) => (c as Node2D).key === key) as Node2D | undefined;

    it("reads props a fraction of a frame either side of it", () => {
        const evaluator = sliding();
        evaluator.stateAtSample(3, 0.25);
        expect(probeIn(evaluator)!.x).toBeCloseTo(32.5);
        evaluator.stateAtSample(3, -0.5);
        expect(probeIn(evaluator)!.x).toBeCloseTo(25);
    });

    it("goes back to the frame itself after a sample, though the frame is the same", () => {
        const evaluator = sliding();
        evaluator.stateAt(3);
        evaluator.stateAtSample(3, 0.25);
        evaluator.stateAt(3);
        expect(probeIn(evaluator)!.x).toBeCloseTo(30);
    });

    it("keeps the frame's own nodes, whatever time a sample reads", () => {
        const evaluator = sliding();
        evaluator.stateAtSample(5, -0.4);
        expect(probeIn(evaluator, "late")).toBeDefined();
        evaluator.stateAtSample(4, 0.4);
        expect(probeIn(evaluator, "late")).toBeUndefined();
    });

    it("measures motion at the sample's own time, so history is the timeline's, not the sampling order's", () => {
        const evaluator = sliding();
        const velocity = () => {
            const pass = new MotionPass();
            evaluator.layout();
            evaluator.render(pass);
            return pass.velocity.get(probeIn(evaluator)!.id)!;
        };
        evaluator.stateAtSample(3, 0.4);
        expect(velocity()).toBeCloseTo(100);
        evaluator.stateAtSample(3, -0.4);
        expect(velocity()).toBeCloseTo(100);
        evaluator.stateAt(4);
        expect(velocity()).toBeCloseTo(100);
    });

    it("finds the nodes keeping a shutter of their own", () => {
        const { registry } = probeRegistry();
        const blur = Effects.motionBlur({ length: 100 });
        const clip = comp([probe("p", { effects: blur }), probe("q")], [slide("p", 100, 1)]);
        const evaluator = evaluatorFor(project([track("a", clip)]), { registry });
        evaluator.stateAt(2);
        const id = probeIn(evaluator)!.id;
        expect(evaluator.shutterClasses(null)).toEqual([{ shutter: { angle: 360, phase: 0 }, nodeIds: [id] }]);
        // The scene's own shutter covers it already.
        expect(evaluator.shutterClasses({ angle: 360, phase: 0 })).toEqual([]);
    });
});
