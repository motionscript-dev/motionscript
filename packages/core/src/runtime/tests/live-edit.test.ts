import { describe, expect, it } from "vitest";

import { comp, node, openController, project, still, track } from "@/runtime/document.fixtures";
import { FakeRenderContext } from "@/runtime/runtime.fixtures";

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A card that moves to 200 and back out again on its own, with a dot in it nothing moves. */
const doc = (dot: Record<string, unknown> = {}, card: Record<string, unknown> = {}) => project([track("a", comp([
    node("card", "rect", { width: 100, height: 60, ...card }),
    node("dot", "rect", { width: 20, height: 20, ...dot }, "card"),
], [{ target: "card", args: { x: 200 }, duration: 1 }, 0.5]))], { viewport: { width: 800, height: 600 } });

async function open(frame = 0, renderContext = new FakeRenderContext()) {
    const opened = openController(doc(), { renderContext });
    await opened.controller.seek(frame);
    await flush();
    const x = (path = "0") => opened.controller.getNodeBox(path)!.center.x;
    return { ...opened, rc: renderContext, x };
}

describe("a live edit", () => {
    it("holds over what the document animates, at every frame", async () => {
        const { controller, x } = await open(10);
        expect(x()).toBeCloseTo(200, 6);
        controller.beginEdit().set("0", { x: -150 });
        expect(x()).toBeCloseTo(-150, 6);
        await controller.seek(3);
        expect(x()).toBeCloseTo(-150, 6);
        await controller.seek(10);
        expect(x()).toBeCloseTo(-150, 6);
        controller.dispose();
    });

    it("adds to what it gave a node before", async () => {
        const { controller } = await open();
        const edit = controller.beginEdit();
        edit.set("0", { x: 40 });
        edit.set("0", { y: 25 });
        expect(controller.getNodeBox("0")!.center).toEqual({ x: 40, y: 25 });
        controller.dispose();
    });

    it("measures what it made larger before anything reads it", async () => {
        const { controller } = await open();
        controller.beginEdit().set("0", { width: 300 });
        expect(controller.getNodeBox("0")!.width).toBe(300);
        controller.dispose();
    });

    it("cancelled, leaves every node as the frame has it", async () => {
        const { controller, x } = await open(3);
        const before = [controller.getNodePropsAt("0"), controller.getNodePropsAt("0.0")];
        const edit = controller.beginEdit();
        edit.set("0", { x: -150, width: 300, fill: "#ff0000" });
        edit.set("0.0", { x: 10, opacity: 0.2 });
        edit.cancel();
        expect([controller.getNodePropsAt("0"), controller.getNodePropsAt("0.0")]).toEqual(before);
        await controller.seek(10);
        expect(x()).toBeCloseTo(200, 6);
        expect(x("0.0")).toBeCloseTo(200, 6);
        controller.dispose();
    });

    it("cancelled at another frame than it began at, leaves that frame's values", async () => {
        const { controller, x } = await open(0);
        const edit = controller.beginEdit();
        edit.set("0", { x: 200 });
        // Where the document puts it too, so nothing changes hands here.
        await controller.seek(10);
        edit.cancel();
        expect(x()).toBeCloseTo(200, 6);
        await controller.seek(0);
        expect(x()).toBeCloseTo(0, 6);
        controller.dispose();
    });

    it("lets go of one node alone", async () => {
        const { controller, x } = await open();
        const edit = controller.beginEdit();
        edit.set("0", { x: 40 });
        edit.set("0.0", { x: 10 });
        edit.unset("0.0");
        expect(x()).toBeCloseTo(40, 6);
        expect(x("0.0")).toBeCloseTo(40, 6);
        controller.dispose();
    });

    it("is shown over one begun earlier, which is as it was once it goes", async () => {
        const { controller, x } = await open();
        const [first, second] = [controller.beginEdit(), controller.beginEdit()];
        second.set("0", { x: 40 });
        first.set("0", { x: 10, y: 5 });
        expect(controller.getNodeBox("0")!.center).toEqual({ x: 40, y: 5 });
        second.cancel();
        expect(x()).toBeCloseTo(10, 6);
        controller.dispose();
    });

    it("committed, stays until the document that has it, and is not seen after", async () => {
        const { controller, rc, x } = await open();
        const edit = controller.beginEdit();
        edit.set("0.0", { x: 30 });
        edit.commit();
        await flush();
        expect(x("0.0")).toBeCloseTo(30, 6);
        edit.set("0.0", { x: 99 });
        expect(x("0.0")).toBeCloseTo(30, 6);

        const renders = rc.renderCount;
        controller.setProject(doc({ x: 31 }));
        // The canvas goes from the edit to the document, with nothing between.
        expect(rc.renderCount).toBe(renders);
        await controller.whenReplaced();
        expect(x("0.0")).toBeCloseTo(31, 6);
        controller.setProject(doc({ x: 7 }));
        await controller.whenReplaced();
        expect(x("0.0")).toBeCloseTo(7, 6);
        controller.dispose();
    });

    it("open across a change of document, stays on over the new one", async () => {
        const { controller, x } = await open();
        const edit = controller.beginEdit();
        edit.set("0.0", { x: 30 });
        controller.setProject(doc({ x: 5, height: 40 }));
        await controller.whenReplaced();
        expect(x("0.0")).toBeCloseTo(30, 6);
        expect(controller.getNodeBox("0.0")!.height).toBe(40);
        edit.cancel();
        expect(x("0.0")).toBeCloseTo(5, 6);
        controller.dispose();
    });

    it("is of the track it was begun on", async () => {
        const box = (x: number) => still(node("box", "rect", { width: 10, height: 10, x }));
        const { controller } = openController(project([track("a", box(1), { duration: 0.5 }), track("b", box(2), { duration: 0.5, startAt: 0.5 })]));
        await controller.seek(0);
        controller.beginEdit().set("0", { x: 50 });
        await controller.seek(7);
        expect(controller.getNodePropsAt("0")).toMatchObject({ x: 2 });
        await controller.seek(0);
        expect(controller.getNodePropsAt("0")).toMatchObject({ x: 50 });
        controller.dispose();
    });

    it("of a path the tree has not is nothing", async () => {
        const { controller, x } = await open();
        expect(() => controller.beginEdit().set("9.9", { x: 1 })).not.toThrow();
        expect(x()).toBe(0);
        controller.dispose();
    });
});

/** A surface whose display and GPU are the test's. */
class PacedContext extends FakeRenderContext {
    late = false;
    private waiting: (() => void)[] = [];
    override get behind() { return this.late; }
    override nextFrame() { return new Promise<void>((resolve) => { this.waiting.push(resolve); }); }
    async frame() {
        for (const go of this.waiting.splice(0)) go();
        await flush();
    }
}

describe("what a live edit shows", () => {
    it("is painted once a frame, as it is by then", async () => {
        const rc = new PacedContext();
        const { controller } = await open(0, rc);
        const renders = rc.renderCount;
        const edit = controller.beginEdit();
        for (const x of [1, 2, 3]) edit.set("0", { x });
        expect(rc.renderCount).toBe(renders);
        await rc.frame();
        expect(rc.renderCount).toBe(renders + 1);
        await rc.frame();
        expect(rc.renderCount).toBe(renders + 1);

        edit.set("0", { x: 4 });
        // A host that needs it now paints now, and the frame has nothing left to do.
        controller.repaint();
        await rc.frame();
        expect(rc.renderCount).toBe(renders + 2);
        controller.dispose();
    });
});

describe("playback with a GPU that can't keep up", () => {
    it("skips frames rather than showing each later than the last, and stops on the one it is at", async () => {
        const rc = new PacedContext();
        const { controller, clock } = await open(0, rc);
        const painted: number[] = [];
        controller.onFramePainted = (frame) => painted.push(frame);
        controller.play();
        await clock.simulateTick(0.1);
        rc.late = true;
        await clock.simulateTick(0.2);
        await clock.simulateTick(0.3);
        rc.late = false;
        await clock.simulateTick(0.4);
        rc.late = true;
        await clock.simulateTick(0.5);
        expect(painted).toEqual([1, 4]);
        controller.pause();
        expect(painted).toEqual([1, 4, 5]);
        controller.dispose();
    });
});
