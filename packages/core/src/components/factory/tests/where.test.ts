import { describe, expect, it } from "vitest";

import type { NodeView } from "@/components/factory/api";
import { component2d } from "@/components/factory/component2d";
import { component3d } from "@/components/factory/component3d";
import { Types } from "@/components/factory/types";
import { Rect } from "@/components/builtins/geometry/geometry";
import { Canvas3D } from "@/components/builtins/three/canvas3d";
import { Box3D, Group3D } from "@/components/builtins/three/three";
import type { Node2D } from "@/components/trees/2d/node2d";
import { laidOut, recorded } from "@/components/trees/tests/recording-context.fixtures";
import type { BoxBounds } from "@/layout/bounds";
import { projectNode3DAt } from "@/runtime/node-picking";
import { SceneCamera } from "@/components/builtins/three/tests/scene-wide.fixtures";
import { comp, openController, project, track, node as row } from "@/runtime/document.fixtures";
import { FakeMeasureContext, FakeRenderContext } from "@/runtime/runtime.fixtures";
import { Graphics3D } from "@/render3d/graphics3d";
import { applyMatrix4, identity4, multiply4, transformMatrix4, type Matrix4 } from "@/render3d/matrix4";
import type { Scene3D } from "@/render3d/scene3d";
import { Solid } from "@/render3d/solid/solid";
import { Registry } from "@/document/registry";

type Point = [number, number, number];
type Ctor = new (props?: Record<string, unknown>) => Node2D;
const build = (component: unknown, props: Record<string, unknown> = {}) => new (component as Ctor)(props);

/** What each reader's `render` was told, by its id. */
const told = new Map<string, unknown>();
let ask: (on: NodeView) => unknown = (on) => on.toHere([0, 0, 0]);

const Asker = component3d({
    key: "whereAsker",
    state: { on: Types.nodeRef(), tag: "asker" },
    render: (ctx, s) => {
        const at = s.on ? ask(s.on) : undefined;
        told.set(s.tag, at);
        if (Array.isArray(at)) ctx.draw(new Graphics3D().mesh(Solid.box(), { position: at as unknown as Point }));
    },
});

function scene(children: unknown[]): Scene3D {
    const canvas = new Canvas3D({ width: 400, height: 300, children } as never);
    canvas.layout({ x: 0, y: 0, width: 400, height: 300 } as BoxBounds, new FakeMeasureContext());
    return (canvas as unknown as { _scene3D(): Scene3D })._scene3D();
}

/** Every node's matrix as the renderer is handed it: what a point in that node becomes in the scene. */
function drawnMatrices(drawn: Scene3D): Map<string, Matrix4> {
    const out = new Map<string, Matrix4>(), stack: Matrix4[] = [identity4()];
    for (const op of drawn.ops()) {
        if (op.kind === "push") {
            const above = stack.at(-1)!, m = multiply4(above, transformMatrix4(op.transform, above));
            if (op.transform?.key) out.set(op.transform.key, m);
            stack.push(m);
        } else if (op.kind === "pop") stack.pop();
    }
    return out;
}

function near(actual: unknown, expected: readonly number[]): void {
    expect(actual).toHaveLength(expected.length);
    (actual as number[]).forEach((n, i) => expect(n).toBeCloseTo(expected[i]!, 6));
}

const TILTED = { position: [3, 1, -2], rotation: [20, 35, -10], scale: [2, 1.5, 0.5] };

describe("a point on another 3D node", () => {
    it.each([
        ["moved, turned and stretched", [new Box3D({ id: "land", ...TILTED } as never), new Asker({ id: "me", on: "land", position: [1, 0, 4], rotation: [0, 70, 0] } as never)]],
        ["in groups of their own", [
            new Group3D({ position: [0, 5, 0], rotation: [0, 0, 30], scale: 2, children: [new Box3D({ id: "land", ...TILTED } as never)] } as never),
            new Group3D({ position: [-4, 0, 1], rotation: [15, 0, 0], children: [new Group3D({ scale: [1, 3, 1], children: [new Asker({ id: "me", on: "land", x: 2 } as never)] } as never)] } as never),
        ]],
        ["aimed at a point", [
            new Group3D({ rotation: [0, 40, 0], children: [new Box3D({ id: "land", position: [2, 2, 2], lookAt: [0, 0, 9] } as never)] } as never),
            new Asker({ id: "me", on: "land", lookAt: [5, 5, 5], y: 1 } as never),
        ]],
    ])("is where the renderer draws it: %s", (_, children) => {
        ask = (on) => on.toHere([0.4, -0.2, 0.7]);
        const m = drawnMatrices(scene(children));
        const { x, y, z } = applyMatrix4(m.get("land")!, { x: 0.4, y: -0.2, z: 0.7 });
        const at = told.get("asker") as Point;
        const mine = applyMatrix4(m.get("me")!, { x: at[0], y: at[1], z: at[2] });
        near([mine.x, mine.y, mine.z], [x, y, z]);
    });

    it("and back is the point it was", () => {
        ask = (on) => on.toHere(on.fromHere([0.3, 2, -5])!);
        scene([new Box3D({ id: "land", ...TILTED } as never), new Asker({ on: "land", position: [1, 0, 4], rotation: [0, 70, 0] } as never)]);
        near(told.get("asker"), [0.3, 2, -5]);
    });

    it("answers in the form it was asked in", () => {
        ask = (on) => on.toHere({ x: 1, y: 0, z: 0 });
        scene([new Box3D({ id: "land", x: 2 } as never), new Asker({ on: "land" } as never)]);
        expect(told.get("asker")).toEqual({ x: 3, y: 0, z: 0 });
    });

    it("counts coordinates a parent places its children by", () => {
        const Hill = component3d({ key: "whereHill", space: () => ({ toLocal: (x, y, z) => ({ x, y: y + x * 2, z }) }) });
        ask = (on) => on.toHere([0, 0, 0]);
        scene([new Hill({ children: [new Box3D({ id: "stone", x: 3 } as never)] } as never), new Asker({ on: "stone" } as never)]);
        near(told.get("asker"), [3, 6, 0]);
    });

    it("is not told across two 3D canvases, nor on something scaled to nothing", () => {
        ask = (on) => ({ to: on.toHere([0, 0, 0]), from: on.fromHere([0, 0, 0]) });
        const other = new Canvas3D({ width: 10, height: 10, children: [new Box3D({ id: "land", x: 2 } as never)] } as never);
        const mine = new Canvas3D({ width: 10, height: 10, children: [new Asker({ on: "land" } as never)] } as never);
        recorded(laidOut(build(Rect, { width: 100, height: 100, children: [other, mine] }), { x: 0, y: 0, width: 100, height: 100 }));
        expect(told.get("asker")).toEqual({ to: null, from: null });

        scene([new Box3D({ id: "land", x: 2, scale: 0 } as never), new Asker({ on: "land" } as never)]);
        expect(told.get("asker")).toEqual({ to: [2, 0, 0], from: null });
    });

    it("finds a camera where it orbits to, and lets a camera follow a node", () => {
        const Orbiter = component3d({
            key: "whereOrbiter",
            state: { on: Types.nodeRef() },
            render: (ctx, s) => ctx.camera({ type: "perspective", target: s.on?.toHere([0, 0, 0]) ?? [0, 0, 0], orbit: 90, elevation: 0, distance: 4 }),
        });
        ask = (on) => on.toHere([0, 0, 0]);
        const drawn = scene([
            new Group3D({ x: 1, children: [new Box3D({ id: "car", y: 2 } as never)] } as never),
            new Orbiter({ id: "cam", on: "car" } as never),
            new Asker({ on: "cam", z: 1 } as never),
        ]);
        expect(drawn.ops().find((op) => op.kind === "camera")).toMatchObject({ camera: { target: [1, 2, 0] } });
        near(told.get("asker"), [5, 2, -1]);
    });

    it("tells two cameras that ask for each other nothing, and does not hang", () => {
        const Mirror = component3d({
            key: "whereMirror",
            state: { on: Types.nodeRef(), tag: "" },
            render: (ctx, s) => {
                const at = s.on?.toHere([0, 0, 0]) ?? null;
                told.set(s.tag, at);
                ctx.camera({ type: "perspective", position: at ?? [0, 0, 5] });
            },
        });
        const drawn = scene([new Mirror({ id: "a", on: "b", tag: "a" } as never), new Mirror({ id: "b", on: "a", tag: "b" } as never)]);
        expect(drawn.ops().filter((op) => op.kind === "camera")).toHaveLength(2);
    });

    it("says what to write for a flat point", () => {
        const issues = (asked: typeof ask) => {
            ask = asked;
            return scene([new Box3D({ id: "land" } as never), new Asker({ on: "land" } as never)]).issues.map((i) => i.message).join();
        };
        expect(issues((on) => on.toHere({ x: 0, y: 0 }))).toContain("In 3D, toHere takes a point as [x, y, z].");
    });
});

describe("a point on another 2D node", () => {
    const Flat = component2d({
        key: "whereFlat",
        state: { on: Types.nodeRef() },
        render: (_, s) => void told.set("flat", s.on && ask(s.on)),
    });
    const inRoot = (children: unknown[]) => recorded(laidOut(build(Rect, { id: "root", width: 400, height: 400, children }), { x: 0, y: 0, width: 400, height: 400 }));

    it("is y up from its centre, in the reader's frame", () => {
        ask = (on) => on.toHere({ x: 5, y: 5 });
        inRoot([build(Rect, { id: "dot", x: 30, y: 20, width: 10, height: 10 }), build(Flat, { id: "f", on: "dot", x: -10, width: 10, height: 10 })]);
        const at = told.get("flat") as { x: number; y: number };
        expect(at.x).toBeCloseTo(45);
        expect(at.y).toBeCloseTo(25);
    });

    it("counts turn and a stretch one way only, which `frame` could not", () => {
        ask = (on) => [on.toHere({ x: 10, y: 0 }), on.fromHere(on.toHere({ x: 10, y: 4 })!)];
        inRoot([build(Rect, { id: "dot", rotation: 90, scaleX: 3, width: 10, height: 10 }), build(Flat, { id: "f", on: "dot", width: 10, height: 10 })]);
        const [end, back] = told.get("flat") as { x: number; y: number }[];
        // Clockwise: its right end points down.
        expect(end!.x).toBeCloseTo(0);
        expect(end!.y).toBeCloseTo(-30);
        expect(back!.x).toBeCloseTo(10);
        expect(back!.y).toBeCloseTo(4);
    });

    it("is not told of a 3D node, and a point in 3D says so", () => {
        ask = (on) => on.toHere({ x: 0, y: 0 });
        const canvas = () => new Canvas3D({ width: 10, height: 10, children: [new Box3D({ id: "land" } as never)] } as never);
        inRoot([canvas(), build(Flat, { on: "land" })]);
        expect(told.get("flat")).toBeNull();
        ask = (on) => on.toHere([0, 0, 0]);
        expect(() => inRoot([build(Rect, { id: "dot" }), build(Flat, { on: "dot" })])).toThrow("In 2D, toHere takes a point as { x, y }.");
    });
});

describe("a point of a 3D scene, for a 2D component", () => {
    const Flat = component2d({
        key: "whereLabel",
        state: { on: Types.nodeRef() },
        render: (_, s) => void told.set("label", s.on && ask(s.on)),
    });
    type Stage = { id?: string; x?: number; y?: number; rotation?: number; at?: Point; eye?: Point };
    const stage = ({ at = [0, 0, 0], eye = [0, 0, 10], ...props }: Stage = {}, mug: Record<string, unknown> = { id: "mug" }) => new Canvas3D({
        width: 400, height: 300, ...props, children: [new SceneCamera({ position: eye, lookAt: 0 } as never), new Box3D({ ...mug, position: at } as never)],
    } as never);
    const inRoot = (children: unknown[]) => recorded(laidOut(build(Rect, { id: "root", width: 800, height: 600, children }), { x: 0, y: 0, width: 800, height: 600 }));
    const label = (props: Record<string, unknown> = {}) => build(Flat, { on: "mug", width: 10, height: 10, ...props });

    it("lands where picking says it is drawn, y up", () => {
        ask = (on) => on.toHere([0.5, 0.5, 0.5]);
        const canvas = stage({ at: [1, 2, -3] });
        inRoot([canvas, label()]);
        const { x, y } = projectNode3DAt(canvas as never, "1", [], [{ x: 0.5, y: 0.5, z: 0.5 }])!.localPoints[0]!;
        expect(y).toBeGreaterThan(0);
        near(told.get("label"), [x, y, 0]);
    });

    it("is from the reader's own centre, whatever moves or turns the canvas and the reader", () => {
        ask = (on) => on.toHere([0, 0, 0]);
        inRoot([stage({ x: 100, y: 50 }), label({ x: 30, y: -20 })]);
        near(told.get("label"), [70, 70, 0]);
        inRoot([stage({ x: 100 }), label({ rotation: 90 })]);
        near(told.get("label"), [0, 100, 0]);
    });

    it("answers as it was asked", () => {
        ask = (on) => on.toHere({ x: 0, y: 0, z: 0 });
        inRoot([stage({ x: 10 }), label()]);
        expect(told.get("label")).toEqual({ x: expect.closeTo(10), y: expect.closeTo(0), z: 0 });
    });

    it("is null behind the camera, and a point still outside the picture", () => {
        ask = (on) => on.toHere([0, 0, 0]);
        inRoot([stage({ at: [0, 0, 20] }), label()]);
        expect(told.get("label")).toBeNull();
        inRoot([stage({ at: [50, 0, 0] }), label()]);
        expect((told.get("label") as Point)[0]).toBeGreaterThan(200);
    });

    it("is through the canvas the node is in, and through a canvas named itself", () => {
        ask = (on) => on.toHere([0, 0, 0]);
        const two = () => [stage({ id: "left", x: -200 }, { id: "other" }), stage({ id: "right", x: 200 })];
        inRoot([...two(), label()]);
        near(told.get("label"), [200, 0, 0]);
        inRoot([...two(), label({ on: "left" })]);
        near(told.get("label"), [-200, 0, 0]);
    });

    it("is not changed by a host looking round the scene", () => {
        ask = (on) => on.toHere([0.5, 0.5, 0.5]);
        const canvas = stage();
        inRoot([canvas, label()]);
        const before = told.get("label");
        (canvas as unknown as { _sceneView: unknown })._sceneView = { nodeId: "c", orbit: 90, elevation: 40, distance: 30, rect: { x: 0, y: 0, width: 400, height: 300 }, inset: null, background: "#000" };
        expect(projectNode3DAt(canvas as never, "1", [], [{ x: 0.5, y: 0.5, z: 0.5 }])!.localPoints[0]!.x).not.toBeCloseTo((before as Point)[0], 0);
        inRoot([canvas, label()]);
        expect(told.get("label")).toEqual(before);
    });
});

describe("while things move", () => {
    it("lands on the picture where the node is on this very frame, in any order of frames", async () => {
        ask = (on) => on.toHere([0, 0, 0]);
        const Label = component2d({ key: "whereTag", state: { on: Types.nodeRef() }, render: (_, s) => void told.set("tag", s.on && ask(s.on)) });
        const doc = project([track("a", comp([
            row("label", "whereTag", { on: "land", width: 10, height: 10 }),
            row("stage", "canvas3d", { width: 400, height: 300 }),
            row("land", "box3d", {}, "stage"),
        ], [{ target: "land", type: "moveTo", args: { x: 2 }, duration: 1, ease: "linear" } as never]))], { viewport: { width: 400, height: 300 } });
        const { controller } = openController(doc, { renderContext: new FakeRenderContext(), registry: new Registry({ nodes: { whereTag: Label as never } }) });
        const x: number[] = [];
        for (const frame of [0, 3, 7, 3, 0]) {
            await controller.seek(frame);
            x.push((told.get("tag") as Point)[0]);
        }
        expect(x[0]).toBeCloseTo(0);
        expect(x[1]!).toBeGreaterThan(x[0]!);
        expect(x[2]!).toBeGreaterThan(x[1]!);
        expect([x[3], x[4]]).toEqual([x[1], x[0]]);
        controller.dispose();
    });

    it("is where the other stands on this very frame, whichever way it is reached", async () => {
        ask = (on) => on.toHere([0, 0, 0]);
        const doc = project([track("a", comp([
            row("stage", "canvas3d", { width: 400, height: 300 }),
            // Drawn before the land it reads: it must not see last frame's.
            row("me", "whereAsker", { on: "land" }, "stage"),
            row("rig", "group3d", {}, "stage"),
            row("land", "box3d", { y: 1 }, "rig"),
        ], [{ target: "rig", type: "moveTo", args: { x: 10 }, duration: 1 } as never]))], { viewport: { width: 400, height: 300 } });
        const { controller } = openController(doc, { renderContext: new FakeRenderContext(), registry: new Registry({ nodes: { whereAsker: Asker as never } }) });
        for (const frame of [0, 3, 7, 10, 2]) {
            await controller.seek(frame);
            const at = told.get("asker") as Point;
            near(at, [(controller.getNodePropsAt("0.1") as { x: number }).x, 1, 0]);
        }
        expect((told.get("asker") as Point)[0]).toBeGreaterThan(0);
        controller.dispose();
    });
});
