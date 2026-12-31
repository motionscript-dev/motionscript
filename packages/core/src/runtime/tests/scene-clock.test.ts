import { describe, expect, it } from "vitest";
import { component3d } from "@/components/factory/component3d";
import { Types } from "@/components/factory/types";
import { Canvas3D } from "@/components/builtins/three/canvas3d";
import { Box3D } from "@/components/builtins/three/three";
import type { Node } from "@/components/trees/node/node";
import { generated } from "@/components/factory/tests/generated.fixtures";
import { Registry } from "@/document/registry";
import type { CompositionDocument } from "@/document/types";
import { MotionTrace } from "@/render/motion-trace";
import { Mat } from "@/render3d/builders";
import { Gpu } from "@/render3d/gpu";
import { Graphics3D } from "@/render3d/graphics3d";
import type { Clock3D } from "@/render3d/scene-settings";
import type { Scene3D, Scene3DOp } from "@/render3d/scene3d";
import type { StateEvaluator } from "@/runtime/state-evaluator";
import { comp, evaluatorFor, FPS, node, precompFor, project, track, type Step } from "@/runtime/document.fixtures";

/** Smoke driven by `heat`. */
const Smoke = component3d({
    key: "smoke",
    state: { heat: Types.number(1) },
    render: (ctx, s) => {
        const sim = Gpu.sim({ step: 0.05, textures: { dye: Gpu.grid([4, 4, 4]) }, uniforms: { heat: s.heat }, passes: [Gpu.kernel("@compute fn k() {}", { over: "dye" })] });
        ctx.draw(new Graphics3D().volume({ width: 1, material: Mat.volume("fn medium(in: VolumeIn) -> Medium {}", { textures: { dye: sim.textures.dye } }) }));
    },
});
const registry = () => new Registry({ nodes: { smoke: Smoke as never } });

const linear = { easing: { kind: "linear" } } as const;
/** The box goes 1 a second. */
const moving: Step[] = [
    { target: "box", args: { x: 4 }, duration: 4, ...linear },
];

function doc(clock: Clock3D | null, more: Partial<{ view: object; box: object; steps: Step[]; nodes: CompositionDocument["nodes"] }> = {}): CompositionDocument {
    return comp([
        { ...node("view", "canvas3d", { width: 100, height: 100, clock }), ...more.view },
        { ...node("box", "box3d", {}, "view"), ...more.box },
        ...(more.nodes ?? []),
    ], more.steps ?? moving, 4);
}

const open = (clip: CompositionDocument): StateEvaluator => evaluatorFor(project([track("a", clip)]), { registry: registry() });
const viewport = (evaluator: StateEvaluator) => evaluator.currentCanvas!._allChildren[0] as Node & { _scene3D(): Scene3D };
const sceneAt = (evaluator: StateEvaluator, frame: number): Scene3D => {
    evaluator.stateAt(frame);
    return viewport(evaluator)._scene3D();
};
type Push = Extract<Scene3DOp, { kind: "push" }>;
const pushes = (scene: Scene3D) => scene.ops().filter((op): op is Push => op.kind === "push");
const xOf = (scene: Scene3D, id = "box") => (pushes(scene).find((op) => op.transform?.key === id)?.transform?.position as { x: number } | undefined)?.x ?? 0;

describe("a scene on a clock", () => {
    // Every fourth frame of the fixtures' own rate.
    const clock = { fps: FPS / 4 };

    it("stands as it was at its last step", () => {
        const evaluator = open(doc(clock));
        const seen = Array.from({ length: 9 }, (_, frame) => xOf(sceneAt(evaluator, frame)) * FPS);
        seen.forEach((x, frame) => expect(x, `${frame}`).toBeCloseTo(Math.floor(frame / 4) * 4, 6));
        // However the frame was reached.
        for (const frame of [30, 3, 7]) expect(xOf(sceneAt(evaluator, frame)) * FPS).toBeCloseTo(Math.floor(frame / 4) * 4, 6);
    });

    it("is every frame without one, or with what is none", () => {
        for (const none of [null, { fps: 0 }, { fps: "12" }, { camera: true }]) expect(xOf(sceneAt(open(doc(none as never)), 6)) * FPS).toBeCloseTo(6, 6);
    });

    it("starts when the viewport comes in", () => {
        const late = doc(clock, { view: { startAt: 3 / FPS, endAt: 4 }, steps: [3 / FPS, ...moving] });
        const x = (frame: number) => xOf(sceneAt(open(late), frame)) * FPS;
        expect([3, 6, 7, 10, 11].map((frame) => Math.round(x(frame)))).toEqual([0, 0, 4, 4, 8]);
    });

    it("has what comes and goes do so at a step", () => {
        const evaluator = open(doc(clock, { box: { startAt: 5 / FPS, endAt: 9 / FPS }, steps: [] }));
        const there = (frame: number) => pushes(sceneAt(evaluator, frame)).some((op) => op.transform?.key === "box");
        expect(Array.from({ length: 14 }, (_, frame) => there(frame))).toEqual([...Array(8).fill(false), ...Array(4).fill(true), false, false]);
    });

    it("leaves the camera free, unless it is to step too", () => {
        const steps: Step[] = [{ target: "view", args: { distance: 12 }, duration: 4, ...linear }];
        const distance = (camera: boolean | undefined, frame: number) =>
            (sceneAt(open(doc({ ...clock, ...(camera !== undefined && { camera }) }, { steps })), frame).cameraDescriptor() as { distance: number }).distance;
        expect(distance(undefined, 6)).toBeCloseTo(8 + 6 / FPS, 6);
        expect(distance(true, 6)).toBeCloseTo(8 + 4 / FPS, 6);
        const one = sceneAt(open(doc(clock, { steps })), 6);
        expect(one.ops().filter((op) => op.kind === "camera")).toHaveLength(1);
        one.assertBalanced();
    });

    it("steps its simulations' time, and drives them as the clip does", () => {
        const nodes = [node("smoke", "smoke", {}, "view")];
        const steps: Step[] = [{ target: "smoke", args: { heat: 5 }, duration: 4, ...linear }];
        const [on, off] = [clock, null].map((c) => sceneAt(open(doc(c, { nodes, steps })), 6));
        const at = sceneAt(open(doc(null, { nodes, steps })), 4);
        expect(on.sims()[0].track.values).toEqual(at.sims()[0].track.values);
        expect(on.sims()[0].key).toBe(at.sims()[0].key);
        expect(off.sims()[0].track.values.length).toBeGreaterThanOrEqual(at.sims()[0].track.values.length);
    });

    it("calls what a component built by its name on the stage", () => {
        class Furnished extends generated(Canvas3D) {
            constructor(...args: ConstructorParameters<typeof Canvas3D>) {
                super(...args);
                this.add(new Box3D({ fill: "red" }));
            }
        }
        const registry = new Registry({ nodes: { furnished: Furnished as never } });
        const evaluator = evaluatorFor(project([track("a", comp([node("view", "furnished", { width: 100, height: 100, clock }), node("box", "box3d", {}, "view")], moving, 4))]), { registry });
        const scene = sceneAt(evaluator, 6);
        const built = viewport(evaluator)._allChildren.map((child) => child.id);
        expect(built).toHaveLength(2);
        expect(pushes(scene).map((op) => op.transform!.key)).toEqual(built);
        expect(xOf(scene) * FPS).toBeCloseTo(4, 6);
    });

    it("keeps the files of what has gone for as long as it shows it", () => {
        const window = (c: Clock3D | null) => {
            const nodes = [{ ...node("floor", "plane3d", { fill: "floor.png" }, "view"), endAt: 1 }];
            const { startFrame, endFrame } = precompFor(project([track("a", doc(c, { nodes }))])).run().tracks[0].assetRecords.get("3d:image:floor.png")!;
            return [startFrame, endFrame];
        };
        expect(window(null)).toEqual([0, 9]);
        expect(window(clock)).toEqual([0, 13]);
    });

    it("was the same scene a frame ago, on the step too", () => {
        const evaluator = open(doc(clock));
        for (const frame of [6, 8]) {
            evaluator.stateAt(frame);
            const before = new MotionTrace({} as never), now = new MotionTrace({} as never);
            const { currentInstance } = evaluator;
            currentInstance!.evaluateAt((frame - 1) / FPS);
            currentInstance!.render(before);
            evaluator.invalidate();
            evaluator.stateAt(frame);
            currentInstance!.render(now);
            const [was, is] = [before, now].map((trace) => xOf([...trace.scenes.values()][0]));
            expect(was).toBeCloseTo(is, 9);
        }
    });

    it("follows the clip as it is changed, and a hand as it changes it", () => {
        const evaluator = open(doc(clock));
        sceneAt(evaluator, 6);
        evaluator.setProject(project([track("a", doc(clock, { box: { props: { y: 2 } } }))]));
        const scene = sceneAt(evaluator, 6);
        expect(xOf(scene) * FPS).toBeCloseTo(4, 6);
        expect((pushes(scene)[0].transform!.position as { y: number }).y).toBe(2);

        const edit = evaluator.edits.begin();
        edit.set("0.0", { x: 9 });
        expect(xOf(viewport(evaluator)._scene3D())).toBe(9);
        edit.cancel();
        expect(xOf(viewport(evaluator)._scene3D()) * FPS).toBeCloseTo(4, 6);
    });
});
