import { afterEach, describe, expect, it } from "vitest";
import type { AssetManifest, CompositionDocument, RenderIssue } from "@motionscript/core";
import { comp, node } from "./document.fixtures";
import { createBrowserEngine } from "../src/engine";

/** The material layers past three's core set draw in a browser's WebGPU: each changes its own object, none is reported unsupported. */

const VIEWPORT = { width: 192, height: 108 };
const FPS = 10;
const MANIFEST: AssetManifest = { image: {}, video: {}, audio: {}, font: {} };

const cleanup: Array<() => void> = [];
afterEach(() => {
    while (cleanup.length) cleanup.pop()!();
});

const CHECKER = {
    width: 4, height: 4, magFilter: "nearest", minFilter: "nearest",
    data: Array.from({ length: 16 }, (_, i) => ((i % 4) + (i >> 2)) % 2 ? [230, 60, 40, 255] : [30, 60, 200, 255]).flat(),
};

/** One object per cell of a 3 x 2 grid; `on` adds each one's layer. */
function objects(on: boolean): Array<Record<string, unknown>> {
    const layer = (props: Record<string, unknown>) => (on ? { material: props } : {});
    return [
        { type: "sphere3d", fill: "#3a0a18", roughness: 0.9, ...layer({ sheen: { color: "#ff9ab8", roughness: 0.35 } }) },
        { type: "sphere3d", fill: "#c8ccd2", metalness: 1, roughness: 0.35, ...layer({ brushed: { amount: 0.9 } }) },
        { type: "sphere3d", fill: "#15161a", metalness: 0.2, roughness: 0.12, ...layer({ film: { thickness: 450 } }) },
        { type: "sphere3d", fill: on ? { noise: "fbm", scale: 3, colors: ["#1d3b2a", "#c9b37a"] } : "#ffffff", ...layer({ maps: { normal: { noise: "cells", scale: 4 }, roughness: { noise: "ridged", scale: 5 } } }) },
        { type: "box3d", width: 1.5, height: 1.5, depth: 1.5, rotation: [25, 35, 0], material: { maps: { color: CHECKER, ...(on ? { projection: "object", size: 0.5 } : { repeat: 2 }) } } },
        { type: "sphere3d", radius: 0.9, segments: 96, fill: "#d96a2b", roughness: 0.45, ...layer({ maps: { height: { noise: "ridged", scale: 2.5, octaves: 5 } }, relief: { height: 0.25, level: 0 } }) },
    ];
}

function scene(on: boolean): CompositionDocument {
    return comp(
        [
            node("bg", "rect", { width: "fill", height: "fill", fill: "#101418" }),
            node("view", "canvas3d", { shadows: false, indirect: false,
                width: "fill", height: "fill", fill: [], orbit: 90, elevation: 0, distance: 10, fov: 40,
                lights: [{ type: "sun", intensity: 0.64, orbit: 120, elevation: 40 }], environment: { type: "studio" },
            }, null, 1),
            ...objects(on).map(({ type, ...props }, i) =>
                node(`o${i}`, type as string, { radius: 1, ...props, position: [(i % 3 - 1) * 2.7, i < 3 ? 1.2 : -1.2, 0] }, "view")),
        ] as never,
        [],
        1 / FPS,
    );
}

async function render(document_: CompositionDocument) {
    const engine = await createBrowserEngine({ viewport: VIEWPORT, fps: FPS, manifest: MANIFEST });
    const canvas = document.createElement("canvas");
    canvas.width = VIEWPORT.width;
    canvas.height = VIEWPORT.height;
    document.body.appendChild(canvas);
    const session = engine.open({ document: document_, viewport: VIEWPORT, fps: FPS, target: canvas });
    cleanup.push(() => { session.dispose(); engine.dispose(); canvas.remove(); });
    const issues: RenderIssue[] = [];
    const still = await session.image({ frame: { kind: "frame", frame: 0 }, onIssue: (i: RenderIssue) => issues.push(i) } as never);
    const bitmap = await createImageBitmap(new Blob([still.bytes as BlobPart]));
    const c = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d", { willReadFrequently: true })!;
    c.drawImage(bitmap, 0, 0);
    return { pixels: c.getImageData(0, 0, bitmap.width, bitmap.height).data, issues };
}

/** Per grid cell: the mean RGB difference between two frames, and how much of `a` is not the background. */
function cells(a: Uint8ClampedArray, b: Uint8ClampedArray) {
    const { width, height } = VIEWPORT;
    return Array.from({ length: 6 }, (_, i) => {
        const x0 = Math.round(((i % 3) * width) / 3), y0 = i < 3 ? 0 : height / 2;
        let diff = 0, drawn = 0, n = 0;
        for (let y = y0; y < y0 + height / 2; y++) {
            for (let x = x0; x < x0 + width / 3; x++) {
                const k = (y * width + x) * 4;
                diff += Math.abs(a[k] - b[k]) + Math.abs(a[k + 1] - b[k + 1]) + Math.abs(a[k + 2] - b[k + 2]);
                if (Math.abs(a[k] - 0x10) + Math.abs(a[k + 1] - 0x14) + Math.abs(a[k + 2] - 0x18) > 12) drawn++;
                n++;
            }
        }
        return { diff: diff / n, drawn: drawn / n };
    });
}

describe("3D material layers", () => {
    it("each change their own object, unreported", async () => {
        const on = await render(scene(true));
        const off = await render(scene(false));
        expect(on.issues).toEqual([]);
        const measured = cells(on.pixels, off.pixels);
        for (const [i, { diff, drawn }] of measured.entries()) {
            expect({ i, drawn: drawn > 0.15 }).toEqual({ i, drawn: true });
            expect({ i, changed: diff > 1 }).toEqual({ i, changed: true });
        }
    });
});
