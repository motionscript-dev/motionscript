import { afterEach, describe, expect, it } from "vitest";
import type { AssetManifest, CompositionDocument, RenderIssue } from "@motionscript/core";
import { comp, node } from "./document.fixtures";
import { createBrowserEngine } from "../src/engine";

/** A picture in a mesh's `fill`, over the whole object or once a side, as the renderer draws it. */

const VIEWPORT = { width: 160, height: 96 };
/** Pixels to a metre, with the origin in the middle. */
const METRE = 24;
const MANIFEST: AssetManifest = { image: {}, video: {}, audio: {}, font: {} };
const cleanup: Array<() => void> = [];
afterEach(() => {
    while (cleanup.length) cleanup.pop()!();
});

const sunset = [{ type: "linear-gradient", colors: ["#ff0000", "#0000ff"], start: { x: 0, y: 1 }, end: { x: 0, y: -1 } }];
/** Red and green below, blue and white above. */
const quarters = { width: 2, height: 2, data: [255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255], magFilter: "nearest", minFilter: "nearest" };
const stacked = { type: "solid", v: 1, root: "a", nodes: { a: { op: "union", of: ["b", "c"] }, b: { op: "box", width: 2, height: 0.8, depth: 2, position: [0, -0.6, 0], part: "lower" }, c: { op: "box", width: 2, height: 0.8, depth: 2, position: [0, 0.6, 0], part: "upper" } } };

const unlit = { lighting: { type: "unlit" } };

/** Two meshes side by side, their middles 1.6 m to each side of the picture's. */
function scene(elevation: number, left: object, right: object): CompositionDocument {
    return comp(
        [
            node("view", "canvas3d", { width: "fill", height: "fill", fill: "#000000", orbit: 90, elevation, projection: "orthographic", frustumHeight: VIEWPORT.height / METRE, tone: "none", environment: { type: "none" }, indirect: false }),
            node("left", "mesh3d", { x: -1.6, ...left }, "view"),
            node("right", "mesh3d", { x: 1.6, ...right }, "view"),
        ] as never,
        [],
        0.1,
    );
}

/** Draws `document` and reads a pixel by how far right and up of the middle it is, in pixels. */
async function drawn(document_: CompositionDocument) {
    const engine = await createBrowserEngine({ viewport: VIEWPORT, fps: 10, manifest: MANIFEST });
    const canvas = document.createElement("canvas");
    Object.assign(canvas, VIEWPORT);
    document.body.appendChild(canvas);
    const session = engine.open({ document: document_, viewport: VIEWPORT, fps: 10, target: canvas });
    cleanup.push(() => { session.dispose(); engine.dispose(); canvas.remove(); });
    const issues: RenderIssue[] = [];
    const still = await session.image({ frame: { kind: "frame", frame: 0 }, onIssue: (i: RenderIssue) => issues.push(i) } as never);
    const context = new OffscreenCanvas(VIEWPORT.width, VIEWPORT.height).getContext("2d", { willReadFrequently: true })!;
    context.drawImage(await createImageBitmap(new Blob([still.bytes as BlobPart])), 0, 0);
    expect(issues).toEqual([]);
    return (x: number, y: number) => [...context.getImageData(VIEWPORT.width / 2 + x, VIEWPORT.height / 2 - y, 1, 1).data.slice(0, 3)] as [number, number, number];
}

const [LEFT, RIGHT] = [-1.6 * METRE, 1.6 * METRE].map(Math.round) as [number, number];

describe("a picture in `fill`", () => {
    // Chromium's software adapter is slow to compile a surface.
    it("runs a gradient once over a box, or once over each side", async () => {
        const box = { geometry: { type: "solid", v: 1, root: "a", nodes: { a: { op: "box", width: 2, height: 2, depth: 2 } } }, fill: sunset, material: unlit };
        // From 30° above, the top face is from 0.37 m to 1.37 m up the picture and the front from -1.37 m to 0.37 m.
        const at = await drawn(scene(30, box, { ...box, fillSpan: "side" }));
        const [topBack, topFront, frontTop, frontFoot] = [30, 13, 4, -28] as const;
        for (const y of [topBack, topFront]) {
            expect(at(LEFT, y)[0]).toBeGreaterThan(240);
            expect(at(LEFT, y)[2]).toBeLessThan(20);
        }
        expect(at(LEFT, frontTop)[0]).toBeGreaterThan(200);
        expect(at(LEFT, frontFoot)[2]).toBeGreaterThan(200);
        // A side of its own starts over on the top face.
        expect(Math.abs(at(RIGHT, topBack)[2] - at(RIGHT, topFront)[2])).toBeGreaterThan(100);
    }, 300_000);

    it("is one over the parts of a mesh, whose own spans the same box", async () => {
        const two = { geometry: stacked, fill: sunset, material: unlit };
        const at = await drawn(scene(0, two, { ...two, parts: { lower: { fill: [{ type: "linear-gradient", colors: ["#00ff00", "#000000"], start: { x: 0, y: 1 }, end: { x: 0, y: -1 } }] } } }));
        const [upper, lower] = [14, -14] as const;
        expect(at(LEFT, upper)[0]).toBeGreaterThan(180);
        expect(at(LEFT, lower)[2]).toBeGreaterThan(180);
        // The lower half of its gradient, not the whole of it.
        expect(at(RIGHT, lower)[1]).toBeLessThan(90);
        expect(at(RIGHT, lower)[1]).toBeGreaterThan(30);
        expect(at(RIGHT, upper)).toEqual(at(LEFT, upper));
    }, 300_000);

    it("lies once a side whatever places the material's pictures, or over the object", async () => {
        const white = { width: 1, height: 1, data: [255, 255, 255, 255] };
        const box = { geometry: stacked, fill: quarters, material: { ...unlit, maps: { opacity: white, size: 0.5 } } };
        const at = await drawn(scene(0, box, { ...box, fillSpan: "object" }));
        // A fifth and four fifths of the way up and across the lower box's front, 2 m by 0.8 m: tiled by `size` they would differ.
        const [west, east, low, high] = [-14, 14, -20, -9] as const;
        expect([at(LEFT + west, low), at(LEFT + east, low), at(LEFT + west, high), at(LEFT + east, high)]).toEqual([[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 255]]);
        // Over the whole object the lower box has the lower half only.
        expect([at(RIGHT + west, low), at(RIGHT + east, high), at(RIGHT + west, 9), at(RIGHT + east, 20)]).toEqual([[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 255]]);
    }, 300_000);
});
