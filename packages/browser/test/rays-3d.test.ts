import { afterEach, expect, it } from "vitest";
import type { AssetManifest, RenderIssue } from "@motionscript/core";
import { comp, node } from "./document.fixtures";
import { createBrowserEngine } from "../src/engine";

/** The passes that send rays are ones a browser's WebGPU takes. */

const VIEWPORT = { width: 96, height: 54 };
const MANIFEST: AssetManifest = { image: {}, video: {}, audio: {}, font: {} };

const cleanup: Array<() => void> = [];
afterEach(() => {
    while (cleanup.length) cleanup.pop()!();
});

it("a glowing wall behind the camera lights a room in a browser", async () => {
    const wall = (id: string, size: [number, number, number], position: [number, number, number], more = {}) =>
        node(id, "box3d", { width: size[0], height: size[1], depth: size[2], position, fill: "#ffffff", ...more }, "view");
    const room = comp([
        node("view", "canvas3d", { width: "fill", height: "fill", orbit: 90, elevation: 0, distance: 1.8, fov: 60, environment: null, indirect: { rays: true }, post: [{ type: "ssr", rays: true }] }, null, 1),
        wall("floor", [4.4, 0.2, 4.4], [0, -2.1, 0], { metalness: 1, roughness: 0 }), wall("ceiling", [4.4, 0.2, 4.4], [0, 2.1, 0]),
        wall("left", [0.2, 4.2, 4.2], [-2.1, 0, 0]), wall("right", [0.2, 4.2, 4.2], [2.1, 0, 0]),
        wall("back", [4.2, 4.2, 0.2], [0, 0, -2.1]), wall("front", [4.2, 4.2, 0.2], [0, 0, 2.1], { fill: "#000000", emission: "#ff0000" }),
    ] as never, [], 0.1);
    const engine = await createBrowserEngine({ viewport: VIEWPORT, fps: 10, manifest: MANIFEST });
    const canvas = Object.assign(document.createElement("canvas"), VIEWPORT);
    document.body.appendChild(canvas);
    const session = engine.open({ document: room, viewport: VIEWPORT, fps: 10, target: canvas });
    cleanup.push(() => { session.dispose(); engine.dispose(); canvas.remove(); });
    const issues: RenderIssue[] = [];
    const still = await session.image({ frame: { kind: "frame", frame: 0 }, onIssue: (i: RenderIssue) => issues.push(i) } as never);
    const bitmap = await createImageBitmap(new Blob([still.bytes as BlobPart]));
    expect(issues).toEqual([]);
    const c = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d", { willReadFrequently: true })!;
    c.drawImage(bitmap, 0, 0);
    const [r, g] = c.getImageData(bitmap.width / 2, bitmap.height / 2, 1, 1).data;
    expect(r).toBeGreaterThan(80);
    expect(g).toBeLessThan(r! / 2);
    // The floor mirrors it.
    expect(c.getImageData(bitmap.width / 2, bitmap.height - 2, 1, 1).data[0]).toBeGreaterThan(80);
}, 60_000);
