import { afterEach, describe, expect, it, vi } from "vitest";
import type { AssetManifest, CompositionDocument, RenderIssue } from "@motionscript/core";
import { comp, node } from "./document.fixtures";
import { createBrowserEngine } from "../src/engine";

/** Light inside a body in a browser's WebGPU, as bright as `@motionscript/server` draws it. */

const VIEWPORT = { width: 120, height: 60 };
const MANIFEST: AssetManifest = { image: {}, video: {}, audio: {}, font: {} };
const cleanup: Array<() => void> = [];
afterEach(() => {
    vi.restoreAllMocks();
    while (cleanup.length) cleanup.pop()!();
});

const WAX = { subsurface: { color: "#ffb080", radius: 1 } };
const VIEW = {
    width: "fill", height: "fill", fill: "#000000", orbit: 90, elevation: 0, distance: 10, fov: 17, indirect: false, environment: { type: "none" },
    lights: [{ type: "sun", intensity: 2, orbit: 260, elevation: 20 }],
};
/**
 * A ball and a sheet, lit from behind. What Chromium's software adapter takes a minute for is to compile a shadow's filters, which it
 * does once they are drawn. So these have no shadows, and those that do come later: they are only made ready.
 */
const BEHIND: CompositionDocument = comp(
    [
        node("view", "canvas3d", { ...VIEW, shadows: false }),
        node("ball", "sphere3d", { radius: 1, position: [-1.5, 0, 0], fill: "#e8e0d0", material: WAX }, "view"),
        node("sheet", "plane3d", { width: 1.8, height: 1.8, position: [1.5, 0, 0], fill: "#60a040", material: { faces: "both", subsurface: { color: "#d8f06a", radius: 0.02 } } }, "view"),
        { ...node("shaded", "canvas3d", { ...VIEW, shadows: true }, null, 1), startAt: 0.8 },
        node("other", "sphere3d", { radius: 1, fill: "#e8e0d0", material: WAX }, "shaded"),
    ] as never,
    [],
    1.5,
);

describe("light inside a body", () => {
    it("comes through as it does on a server, and compiles with shadows", async () => {
        const shaded: Array<Promise<GPURenderPipeline>> = [];
        const { createRenderPipelineAsync, createShaderModule } = GPUDevice.prototype;
        const sources = new WeakMap<GPUShaderModule, string>();
        vi.spyOn(GPUDevice.prototype, "createShaderModule").mockImplementation(function (this: GPUDevice, of) {
            const made = createShaderModule.call(this, of);
            sources.set(made, of.code);
            return made;
        });
        vi.spyOn(GPUDevice.prototype, "createRenderPipelineAsync").mockImplementation(function (this: GPUDevice, of) {
            const made = createRenderPipelineAsync.call(this, of);
            const code = of.fragment && sources.get(of.fragment.module);
            if (["SCATTER", "SHADOWS"].every((on) => code?.includes(`const ${on}: bool = true`))) shaded.push(made);
            return made;
        });
        const engine = await createBrowserEngine({ viewport: VIEWPORT, fps: 10, manifest: MANIFEST });
        const canvas = document.createElement("canvas");
        Object.assign(canvas, VIEWPORT);
        document.body.appendChild(canvas);
        const session = engine.open({ document: BEHIND, viewport: VIEWPORT, fps: 10, target: canvas });
        cleanup.push(() => { session.dispose(); engine.dispose(); canvas.remove(); });
        const issues: RenderIssue[] = [];
        const still = await session.image({ frame: { kind: "frame", frame: 0 }, onIssue: (i: RenderIssue) => issues.push(i) } as never);
        const context = new OffscreenCanvas(VIEWPORT.width, VIEWPORT.height).getContext("2d", { willReadFrequently: true })!;
        context.drawImage(await createImageBitmap(new Blob([still.bytes as BlobPart])), 0, 0);
        /** The mean colour of 16 by 16 pixels. */
        const around = (x: number) => {
            const { data } = context.getImageData(x - 8, 22, 16, 16);
            return [0, 1, 2].map((c) => data.reduce((sum, v, i) => (i % 4 === c ? sum + v : sum), 0) / 256);
        };
        expect(issues).toEqual([]);
        const seen = [30, 90].map(around);
        [[97, 31.7, 1.1], [71, 142, 14]].forEach((server, i) => server.forEach((v, c) => expect(Math.abs(seen[i]![c]! - v), JSON.stringify(seen)).toBeLessThan(3)));
        // A still readies only its own frame; a frame shown also what comes after it.
        await session.seekFrame(0);
        await vi.waitFor(() => expect(shaded.length).toBeGreaterThan(0), { timeout: 30_000 });
        await Promise.all(shaded);
    }, 90_000);
});
