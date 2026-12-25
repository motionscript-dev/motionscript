import { afterEach, describe, expect, it, vi } from "vitest";
import { comp, node, project, track } from "./document.fixtures";
import { createBrowserEngine } from "../src/engine";

const VIEWPORT = { width: 96, height: 64 };
const FPS = 10;

afterEach(() => vi.restoreAllMocks());

describe("a clip's 3D looks", () => {
    it("are compiled beside the page before a frame draws them", { timeout: 120_000 }, async () => {
        const device = GPUDevice.prototype;
        const waited: string[] = [];
        let made = 0, making = 0;
        const { createRenderPipeline, createRenderPipelineAsync } = device;
        vi.spyOn(device, "createRenderPipeline").mockImplementation(function (this: GPUDevice, of) {
            waited.push(of.label ?? "");
            return createRenderPipeline.call(this, of);
        });
        vi.spyOn(device, "createRenderPipelineAsync").mockImplementation(function (this: GPUDevice, of) {
            if (of.label === "r3d-mesh") made++;
            making++;
            return createRenderPipelineAsync.call(this, of).finally(() => making--);
        });

        // No ground at first: its look is the one something see-through needs.
        const changes = [{ coat: { amount: 1 } }, { glass: { amount: 1 } }, { opacity: 0.4 }];
        const document = project([track("t", {
            ...comp([
                node("view", "canvas3d", { width: "fill", height: "fill", distance: 5, fov: 45, ground: false }),
                ...changes.map((_, i) => node(`ball${i}`, "sphere3d", { radius: 0.4, x: i - 1 }, "view", i)),
                // Shadows, and what is cut out of one, only come with this.
                { ...node("shaded", "canvas3d", { width: "fill", height: "fill", distance: 5, shadows: true, lights: [{ type: "sun", shadow: true }] }, null, 1), startAt: 0.8 },
                node("box", "box3d", { width: 0.5, height: 0.5, depth: 0.5 }, "shaded"),
// A few of each: tall, round and cut out, in the wind.
                node("grass", "scatter3d", {
                    things: [{ geometry: { type: "solid", v: 1, root: "a", nodes: { a: { op: "sphere", radius: 0.02 } } } }, { geometry: { type: "solid", v: 1, root: "a", nodes: { a: { op: "box", width: 0.01, height: 0.2, depth: 0.01 } } }, opacity: 0.9, material: { alphaTest: 0.5 } }],
                    density: 60, wind: 0.5, tilt: 20,
                }, "box"),
                                node("leaf", "box3d", { width: 0.5, height: 0.5, depth: 0.1, x: 1, material: { alphaTest: 0.5 } }, "shaded", 1),
            ] as never, [], 1.5),
            commands: changes.map((args, i) => ({ id: `c${i}`, type: "materialTo", targetId: `ball${i}`, at: 0.5 + i * 0.2, duration: 0.2, args })),
        })]);
        const engine = await createBrowserEngine({ viewport: VIEWPORT, fps: FPS, manifest: { image: {}, video: {}, audio: {}, font: {} } });
        const target = window.document.createElement("canvas");
        Object.assign(target, VIEWPORT);
        window.document.body.append(target);
        const session = engine.open({ document, viewport: VIEWPORT, fps: FPS, target });
        try {
            await session.seekFrame(0);
            // Compiled in rounds: what a drawn frame turns out to need as well comes after it.
            await vi.waitFor(() => expect([made >= changes.length, making]).toEqual([true, 0]), { timeout: 90_000, interval: 250 });
            waited.length = 0;
            for (let frame = 1; frame < 15; frame++) await session.seekFrame(frame);
            expect(waited.filter((label) => label.startsWith("r3d"))).toEqual([]);
        } finally {
            session.dispose();
            engine.dispose();
            target.remove();
        }
    });
});
