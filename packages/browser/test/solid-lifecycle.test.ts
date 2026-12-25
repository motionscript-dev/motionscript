import { afterEach, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { Graphics3D, Solid } from "@motionscript/core";
import { component3d } from "@motionscript/core/sdk";
import { comp, node } from "./document.fixtures";
import { createBrowserEngine } from "../src/engine";

/** A player that is closed while its solid is still on the way, as React's double mount closes the first. */

const Cut = component3d({
    key: "cut",
    render: (ctx) => ctx.draw(new Graphics3D().shape(Solid.box().subtract(Solid.sphere({ radius: 0.6 })), { fill: "red" })),
});
// A plain stage: this is about the solid, and a software adapter compiles all that light takes for most of a minute.
const stage = { width: "fill", height: "fill", shadows: "off", indirect: false, lights: [{ type: "sun", intensity: 0.64, orbit: 120, elevation: 40 }] };
const document = comp([node("view", "canvas3d", stage, null, 1), node("it", "cut", {}, "view")] as never, [] as never);

const load = globalThis.fetch;
afterEach(() => vi.unstubAllGlobals());

it("ends quietly, and the player opened after it draws the solid", async () => {
    const wrong: unknown[] = [];
    const onWrong = (e: PromiseRejectionEvent | ErrorEvent) => wrong.push("reason" in e ? e.reason : e.message);
    window.addEventListener("unhandledrejection", onWrong);
    window.addEventListener("error", onWrong);
    let arrive = () => { }, asked = 0;
    const here = new Promise<void>((resolve) => (arrive = resolve));
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input instanceof Request ? input.url : input).includes("ms_model")) {
            asked++;
            await here;
        }
        return load(input, init);
    });
    const engine = await createBrowserEngine({ nodes: { cut: Cut } as never });
    const target = window.document.body.appendChild(window.document.createElement("canvas"));
    const open = () => engine.open({ document, target, viewport: { width: 96, height: 96 }, fps: 10 });

    const first = open();
    const seek = first.seekFrame(0).catch(() => { });
    await vi.waitFor(() => expect(asked).toBeGreaterThan(0), { timeout: 15_000 });
    first.dispose();

    const second = open();
    const drawn = second.seekFrame(0);
    arrive();
    await Promise.all([seek, drawn]);
    expect(second.controller.buildErrors).toEqual([]);
    const { bytes } = await second.image({ frame: 0 } as never);
    const picture = await createImageBitmap(new Blob([bytes as BlobPart]));
    const ctx = new OffscreenCanvas(96, 96).getContext("2d")!;
    ctx.drawImage(picture, 0, 0);
    const { data } = ctx.getImageData(0, 0, 96, 96);
    let red = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i] > 60 && data[i] > 2 * data[i + 1]) red++;
    expect(red).toBeGreaterThan(100);
    second.dispose();
    engine.dispose();
    target.remove();
    await new Promise((r) => setTimeout(r, 50));
    window.removeEventListener("unhandledrejection", onWrong);
    window.removeEventListener("error", onWrong);
    expect(wrong).toEqual([]);
    expect(asked).toBe(1);
});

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
        render: (ctx, s) => ctx.draw(new Graphics3D().shape(Solid.box().subtract(Solid.sphere({ radius: s.hole })), { fill: "red" })),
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
