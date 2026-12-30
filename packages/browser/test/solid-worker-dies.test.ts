import { afterEach, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { Graphics3D, Solid } from "@motionscript/core";
import { component3d } from "@motionscript/core/sdk";
import { comp, node } from "./document.fixtures";
import { createBrowserEngine } from "../src/engine";

/** In a file of its own: a page keeps one worker for a while, and this one has to be the first. */

// A plain stage: this is about the solid, and a software adapter compiles all that light takes for most of a minute.
const stage = { width: "fill", height: "fill", shadows: false, indirect: false, lights: [{ type: "sun", intensity: 0.64, orbit: 120, elevation: 40 }] };

afterEach(() => vi.unstubAllGlobals());

it("plays on when the worker that makes solids ahead dies", async () => {
    let started = 0, died = 0;
    const Real = globalThis.Worker;
    vi.stubGlobal("Worker", class extends Real {
        constructor(url: string | URL, options?: WorkerOptions) {
            super(url, options);
            started++;
        }
        override postMessage(message: { recipe?: string }) {
            if (message.recipe === undefined) return super.postMessage(message);
            died++;
            // As a trap in the modeler ends it: an error, and no answer.
            setTimeout(() => this.dispatchEvent(new ErrorEvent("error", { cancelable: true })), 0);
        }
    });
    const Late = component3d({
        key: "late",
        state: { hole: 0.5 },
        render: (ctx, s) => ctx.draw(new Graphics3D().mesh(Solid.box().subtract(Solid.sphere({ radius: s.hole })), { fill: "red" })),
    });
    const engine = await createBrowserEngine({ nodes: { late: Late } as never });
    const target = window.document.body.appendChild(window.document.createElement("canvas"));
    const nodes = [node("view", "canvas3d", stage, null, 1), ...[0.61, 0.62, 0.63].map((hole, i) => ({ ...node(`it${i}`, "late", { hole }, "view"), startAt: 0.3 + i * 0.1 }))];
    const session = engine.open({ document: comp(nodes as never, [] as never, 1), target, viewport: { width: 96, height: 96 }, fps: 10 });
    await session.seekFrame(0);
    const { controller } = session;
    // Before it plays: on a busy machine the frames would build them all first, and nothing be asked of the worker.
    await vi.waitFor(() => expect(died).toBeGreaterThan(0), { timeout: 15_000 });
    // The clock is the audio's, which only runs after a gesture.
    await userEvent.click(target);
    controller.play();
    await vi.waitFor(() => expect(controller.currentFrame).toBeGreaterThanOrEqual(6), { timeout: 15_000 });
    controller.pause();
    expect(controller.buildErrors).toEqual([]);
    expect(started).toBeLessThanOrEqual(3);
    session.dispose();
    engine.dispose();
    target.remove();
});
