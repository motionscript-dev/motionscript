import { afterEach, describe, expect, it } from "vitest";
import type { AssetManifest, CompositionDocument, RenderIssue } from "@motionscript/core";
import { comp, node } from "./document.fixtures";
import { createBrowserEngine } from "../src/engine";

/** Worn edges, dirt and a picture that hides its repeat in a browser's WebGPU, as `@motionscript/server` draws them. */

const VIEWPORT = { width: 160, height: 96 };
const MANIFEST: AssetManifest = { image: {}, video: {}, audio: {}, font: {} };
const cleanup: Array<() => void> = [];
afterEach(() => {
    while (cleanup.length) cleanup.pop()!();
});

const recessed = { type: "solid", v: 1, root: "a", nodes: { a: { op: "subtract", from: "b", cut: ["c"] }, b: { op: "box", width: 2, height: 2, depth: 2 }, c: { op: "box", width: 1.2, height: 1.2, depth: 1, position: [0, 0, 1] } } };
const checks = { data: [255, 60, 60, 255, 60, 60, 255, 255, 60, 60, 60, 255, 255, 255, 60, 255], width: 2, height: 2 };
const DOCUMENT: CompositionDocument = comp(
    [
        node("view", "canvas3d", { width: "fill", height: "fill", fill: "#000000", orbit: 65, elevation: 20, distance: 9, fov: 30, tone: "none", environment: { type: "none" }, indirect: false,
            lights: [{ type: "sun", intensity: 0.8, orbit: 60, elevation: 40 }, { type: "ambient", intensity: 0.2 }] }),
        node("wall", "plane3d", { width: 16, height: 8, position: [0, 0, -3], fill: "#ffffff", material: { maps: { color: checks, size: 1, breakup: true, breakupGrid: 2 } } }, "view"),
        node("thing", "mesh3d", { geometry: recessed, fill: "#206040", roughness: 0.6, material: { layers: [
            { where: "top", changes: [{ slot: "color", color: "#c0b8a8" }] },
            { where: "edges", width: 0.25, height: -0.01, changes: [{ slot: "color", color: "#f0f0f0" }] },
            { where: "creases", width: 0.4, changes: [{ slot: "color", color: "#603010" }] },
        ] } }, "view"),
    ] as never,
    [],
    0.1,
);

/** The mean red, green and blue of 16 by 16 pixels, row by row, as the server has them. */
const SERVER: number[][] = [
    [113, 81, 72], [173, 117, 118], [169, 115, 122], [168, 124, 133], [173, 126, 126], [173, 112, 114], [169, 123, 110], [161, 128, 122], [167, 125, 115], [168, 114, 104],
    [89, 65, 58], [162, 131, 126], [162, 112, 110], [164, 126, 134], [169, 144, 129], [166, 141, 126], [166, 125, 117], [160, 110, 130], [169, 125, 110], [169, 133, 127],
    [64, 45, 46], [164, 120, 129], [169, 113, 111], [84, 104, 89], [143, 139, 132], [118, 135, 122], [87, 89, 81], [159, 114, 129], [169, 126, 124], [165, 111, 112],
    [42, 38, 34], [162, 117, 123], [165, 118, 117], [113, 118, 105], [72, 69, 44], [107, 123, 110], [102, 92, 94], [163, 119, 119], [160, 125, 133], [170, 128, 121],
    [4, 3, 6], [55, 35, 41], [93, 70, 65], [123, 108, 103], [160, 148, 150], [158, 154, 150], [158, 113, 115], [174, 126, 113], [160, 117, 120], [164, 118, 120],
    [0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0], [6, 5, 5], [42, 22, 25], [90, 70, 69], [127, 85, 88], [163, 122, 114], [168, 116, 122],
];

describe("worn edges", () => {
    // Chromium's software adapter is slow to compile a lit surface.
    it("lie where they do on a server", async () => {
        const engine = await createBrowserEngine({ viewport: VIEWPORT, fps: 10, manifest: MANIFEST });
        const canvas = document.createElement("canvas");
        Object.assign(canvas, VIEWPORT);
        document.body.appendChild(canvas);
        const session = engine.open({ document: DOCUMENT, viewport: VIEWPORT, fps: 10, target: canvas });
        cleanup.push(() => { session.dispose(); engine.dispose(); canvas.remove(); });
        const issues: RenderIssue[] = [];
        const still = await session.image({ frame: { kind: "frame", frame: 0 }, onIssue: (i: RenderIssue) => issues.push(i) } as never);
        const context = new OffscreenCanvas(VIEWPORT.width, VIEWPORT.height).getContext("2d", { willReadFrequently: true })!;
        context.drawImage(await createImageBitmap(new Blob([still.bytes as BlobPart])), 0, 0);
        const seen = Array.from({ length: 60 }, (_, i) => {
            const { data } = context.getImageData((i % 10) * 16, Math.floor(i / 10) * 16, 16, 16);
            return [0, 1, 2].map((c) => Math.round(data.reduce((sum, v, k) => (k % 4 === c ? sum + v : sum), 0) / 256));
        });
        expect(issues).toEqual([]);
        const off = seen.map((s, i) => Math.max(...s.map((v, c) => Math.abs(v - SERVER[i]![c]!))));
        expect(Math.max(...off), JSON.stringify(seen)).toBeLessThan(4);
    }, 300_000);
});
