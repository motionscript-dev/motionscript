import { afterEach, describe, expect, it } from "vitest";
import type { AssetManifest, CompositionDocument, RenderIssue } from "@motionscript/core";
import { comp, node } from "./document.fixtures";
import { createBrowserEngine } from "../src/engine";

/** Light inside a body in a browser's WebGPU, as bright as `@motionscript/server` draws it. */

const VIEWPORT = { width: 240, height: 80 };
const MANIFEST: AssetManifest = { image: {}, video: {}, audio: {}, font: {} };
const cleanup: Array<() => void> = [];
afterEach(() => {
    while (cleanup.length) cleanup.pop()!();
});

/** Lit from behind: a ball, a sheet and the same ball of plaster. */
const BEHIND: CompositionDocument = comp(
    [
        node("view", "canvas3d", { width: "fill", height: "fill", fill: "#000000", orbit: 90, elevation: 0, distance: 10, fov: 23, shadows: "medium", environment: { type: "none" },
            lights: [{ type: "sun", intensity: 2, orbit: 260, elevation: 20 }] }),
        node("ball", "sphere3d", { radius: 1, position: [-3, 0, 0], fill: "#e8e0d0", material: { subsurface: { color: "#ffb080", radius: 1 } } }, "view"),
        node("sheet", "plane3d", { width: 1.8, height: 1.8, fill: "#60a040", material: { faces: "both", subsurface: { color: "#d8f06a", radius: 0.02 } } }, "view"),
        node("plaster", "sphere3d", { radius: 1, position: [3, 0, 0], fill: "#e8e0d0" }, "view"),
    ] as never,
    [],
    0.1,
);

describe("light inside a body", () => {
    // Chromium's software adapter is slow to compile a lit surface with shadows, and slower with this.
    it("comes through as it does on a server", async () => {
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
            const { data } = context.getImageData(x - 8, 32, 16, 16);
            return [0, 1, 2].map((c) => data.reduce((sum, v, i) => (i % 4 === c ? sum + v : sum), 0) / 256);
        };
        expect(issues).toEqual([]);
        const seen = [48, 120, 192].map(around);
        [[100.9, 23, 2.1], [70.5, 141.8, 13.1], [0, 0, 0]].forEach((server, i) => server.forEach((v, c) => expect(Math.abs(seen[i]![c]! - v), JSON.stringify(seen)).toBeLessThan(3)));
    }, 240_000);
});
