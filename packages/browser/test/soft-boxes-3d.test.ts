import { expect, it } from "vitest";
import { Graphics3D, type AssetManifest, type CompositionDocument, type NodeConstructor, type RenderIssue } from "@motionscript/core";
import { component3d } from "@motionscript/core/sdk";
import { createBrowserEngine } from "../src/engine";
import { comp, node } from "./document.fixtures";

/** Soft boxes in Chromium, held against what the native renderer draws of the same document. */

const VIEWPORT = { width: 192, height: 128 };
const MANIFEST: AssetManifest = { image: {}, video: {}, audio: {}, font: {} };

const things = component3d({
    key: "things",
    render: (ctx) => {
        const g3 = new Graphics3D();
        g3.plane({ width: 9, height: 7, rotation: [-90, 0, 0], fill: "#54585f", roughness: 0.25 });
        g3.sphere({ radius: 0.7, segments: 64, position: [-1.7, 0.7, 0], fill: "#e6e8ea", metalness: 1, roughness: 0.05 });
        g3.sphere({ radius: 0.7, segments: 64, position: [0, 0.7, 0], fill: "#e6e8ea", metalness: 1, roughness: 0.35, material: { brushed: { amount: 0.7 } } });
        g3.sphere({ radius: 0.7, segments: 64, position: [1.7, 0.7, 0], fill: "#a01522", roughness: 0.5, material: { coat: { roughness: 0.05 } } });
        ctx.draw(g3);
    },
});

const document_: CompositionDocument = comp([
    node("view", "canvas3d", {
        width: "fill", height: "fill", fill: "#000000", orbit: 90, elevation: 12, distance: 6, fov: 38, target: [0, 0.6, 0], environment: { type: "none" },
        lights: [
            { type: "softBox", intensity: 1, position: [-1.6, 1.8, 2.8], target: [0, 0.5, 0], width: 1.2, height: 2 },
            { type: "softBox", color: "#ffd0a0", intensity: 0.6, position: [3, 1.4, 1], target: [0, 0.5, 0], width: 0.5, height: 2, shadow: false },
        ],
    }),
    node("things", "things", {}, "view"),
] as never, [1]);

/** Averages over 8x8 blocks of the native renderer's picture, `[column, row, r, g, b]`: highlights, what is beside them, and shadows. */
const NATIVE: [number, number, number, number, number][] = [
    [4, 7, 122.3, 122.7, 123.1], [5, 7, 90.9, 91.1, 91.5], [6, 7, 53.5, 47.2, 40.8],
    [5, 8, 5, 5, 5.1], [10, 7, 240.6, 242.4, 244.1], [13, 7, 246.5, 215.7, 187],
    [11, 8, 95, 95.2, 95.5], [12, 6, 217.4, 205.6, 196], [17, 7, 175.9, 105.7, 108.8],
    [20, 7, 240, 133.1, 115.3], [18, 8, 120.6, 24.3, 30.9], [4, 14, 113.5, 119.5, 130.2],
    [12, 13, 80.3, 82.7, 88.8], [20, 11, 88.2, 78.3, 70.5], [7, 10, 59.8, 61.3, 66],
    [12, 10, 46.5, 44.8, 45.1], [16, 10, 67.3, 62.3, 59.8],
];

it("draws soft boxes as the native renderer does", async () => {
    const engine = await createBrowserEngine({ viewport: VIEWPORT, fps: 10, manifest: MANIFEST, nodes: { things: things as NodeConstructor } });
    const session = engine.open({ document: document_, viewport: VIEWPORT, fps: 10 });
    try {
        const issues: RenderIssue[] = [];
        const image = await session.image({ frame: { kind: "frame", frame: 0 }, onIssue: (i: RenderIssue) => issues.push(i) } as never);
        expect(issues).toEqual([]);
        const canvas = new OffscreenCanvas(VIEWPORT.width, VIEWPORT.height).getContext("2d", { willReadFrequently: true })!;
        canvas.drawImage(await createImageBitmap(new Blob([image.bytes as BlobPart])), 0, 0);
        const off = NATIVE.map(([column, row, ...native]) => {
            const px = canvas.getImageData(column * 8, row * 8, 8, 8).data;
            const here = [0, 1, 2].map((c) => px.reduce((sum, v, i) => (i % 4 === c ? sum + v : sum), 0) / 64);
            return Math.max(...here.map((v, c) => Math.abs(v - native[c])));
        });
        expect(Math.max(...off), `off by ${off.map((v) => v.toFixed(1)).join(", ")}`).toBeLessThan(3);
    } finally {
        session.dispose();
        engine.dispose();
    }
}, 60_000);
