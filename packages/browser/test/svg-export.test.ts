import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { StillDocument } from "@motionscript/core";
import { node, still } from "./document.fixtures";
import { createStillRenderer, type StillRenderer } from "../src/still";
import { snapshotPixels } from "./pixels.fixtures";

/**
 * `StillRenderer.toSvg`: the frame written as SVG vectors and drawn back by the
 * browser looks like the frame the renderer drew. Text is left to the
 * renderer's own tests (`web/src/svg/tests`), which load a font.
 */

const VIEWPORT = { width: 160, height: 120 };
let renderer: StillRenderer;

beforeAll(async () => {
    renderer = await createStillRenderer({ viewport: VIEWPORT });
});

afterAll(() => renderer?.dispose());

/** `svg` drawn by the browser over the black the renderer clears to. */
async function drawn(svg: string): Promise<Uint8ClampedArray> {
    const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
    try {
        const img = new Image();
        img.src = url;
        await img.decode();
        const canvas = document.createElement("canvas");
        canvas.width = VIEWPORT.width;
        canvas.height = VIEWPORT.height;
        const ctx = canvas.getContext("2d")!;
        ctx.fillStyle = "#000";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        return ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    } finally {
        URL.revokeObjectURL(url);
    }
}

/** Share of pixels whose colour differs by more than a quarter in some channel. */
async function mismatch(doc: StillDocument): Promise<{ off: number; rasterized: number }> {
    await renderer.render(doc);
    const frame = snapshotPixels((renderer as any).renderContext).pixels;
    const out = renderer.toSvg()!;
    expect(out.width).toBe(VIEWPORT.width);
    const svg = await drawn(out.svg);
    let off = 0;
    for (let i = 0; i < frame.length; i += 4) {
        const d = Math.max(Math.abs(frame[i] - svg[i]), Math.abs(frame[i + 1] - svg[i + 1]), Math.abs(frame[i + 2] - svg[i + 2]));
        if (d > 64) off++;
    }
    return { off: off / (frame.length / 4), rasterized: out.rasterized };
}

describe("a frame as SVG", () => {
    it.each([
        ["a rounded rect with a stroke", still(node("a", "rect", { x: -30, y: 10, width: 60, height: 40, cornerRadius: 8, fill: "#ff3300", stroke: { weight: 4, fill: "#2255ff" } }))],
        ["an ellipse with a gradient", still(node("e", "ellipse", { width: 100, height: 70, fill: { type: "linear-gradient", colors: ["#ffcc00", "#00ccff"] } }))],
        ["a turned rect over a path", still(
            node("p", "path", { width: 80, height: 80, data: "M0 -0.5 L0.5 0.5 L-0.5 0.5 Z", fill: "#33dd66" }, null, 0),
            node("r", "rect", { x: 30, width: 50, height: 20, rotation: 30, fill: "#ffffff" }, null, 1),
        )],
    ])("draws %s as the renderer does, all vectors", async (_name, doc) => {
        const { off, rasterized } = await mismatch(doc);
        expect(rasterized).toBe(0);
        expect(off).toBeLessThan(0.01);
    });

    it("embeds what SVG has no paint for, a conic gradient, as pixels of just that node", async () => {
        const { off, rasterized } = await mismatch(still(
            node("c", "rect", { x: -40, width: 60, height: 60, fill: { type: "conic-gradient", colors: ["#ff0000", "#0000ff"] } }),
            node("v", "rect", { x: 40, width: 40, height: 40, fill: "#00ff00" }),
        ));
        expect(rasterized).toBe(1);
        expect(off).toBeLessThan(0.01);
    });

    it("writes picked nodes in a box just around them, or nothing when none is drawn", async () => {
        await renderer.render(still(
            node("a", "rect", { x: -40, width: 30, height: 20, fill: "#ff0000" }),
            node("b", "rect", { x: 40, width: 30, height: 20, fill: "#00ff00" }),
        ));
        const out = renderer.toSvg({ nodes: ["a"] })!;
        expect([out.width, out.height]).toEqual([30, 20]);
        expect(out.svg).toContain("#ff0000");
        expect(out.svg).not.toContain("#00ff00");
        expect(renderer.toSvg({ nodes: ["missing"] })).toBeUndefined();
    });
});
