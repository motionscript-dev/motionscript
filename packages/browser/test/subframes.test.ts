import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FrameSampling } from "@motionscript/core";
import { comp, node, project, track } from "./document.fixtures";
import { createStillRenderer, type StillRenderer } from "../src/still";
import { snapshotPixels } from "./pixels.fixtures";

/** An export's subframes through the WASM renderer on WebGPU: core's and runtime's tests cover the sequence and the loop. */

const VIEWPORT = { width: 80, height: 20 };

// A white bar crossing a black stage at about 13 px a frame, mid-move on frame 3.
const slide = project([track("t", comp(
    [
        node("bg", "rect", { width: "fill", height: "fill", fill: "#000000" }),
        node("bar", "rect", { width: 10, height: "fill", fill: "#ffffff", x: -40 }, null, 1),
    ],
    [{ target: "bar", args: { x: 40 }, duration: 0.2 }],
    0.4,
))], { fps: 30, viewport: VIEWPORT });

let renderer: StillRenderer;
beforeAll(async () => {
    renderer = await createStillRenderer({ viewport: VIEWPORT, fps: 30 });
});
afterAll(() => renderer.dispose());

async function row(sampling?: FrameSampling): Promise<number[]> {
    await renderer.render(slide, { frame: 3, sampling });
    const { pixels, width, height } = snapshotPixels((renderer as unknown as { renderContext: unknown }).renderContext);
    const y = height >> 1;
    return Array.from({ length: width }, (_, x) => pixels[(y * width + x) * 4]);
}

const partial = (values: number[]) => values.filter((v) => v > 12 && v < 243).length;

describe("subframes on WebGPU", () => {
    it("blurs a moving edge across the shutter", async () => {
        const sharp = await row();
        const blurred = await row({ samples: 16, shutter: true, shutterAngle: 360 });
        expect(partial(sharp)).toBeLessThanOrEqual(2);
        expect(partial(blurred)).toBeGreaterThanOrEqual(12);
        // Averaged in linear light: the bar's light is spread, not added to.
        const linear = (v: number) => ((v / 255 + 0.055) / 1.055) ** 2.4;
        const sum = (values: number[]) => values.reduce((a, v) => a + linear(v), 0);
        expect(Math.abs(sum(blurred) - sum(sharp)) / sum(sharp)).toBeLessThan(0.15);
    });

    it("draws the same pixels every time", async () => {
        const sampling = { samples: 8, shutter: true };
        expect(await row(sampling)).toEqual(await row(sampling));
    });

    it("keeps edges sharp without a shutter, and draws once again after", async () => {
        const sharp = await row();
        expect(partial(await row({ samples: 16 }))).toBeLessThanOrEqual(4);
        await row({ samples: 16, shutter: true });
        expect(await row()).toEqual(sharp);
    });
});
