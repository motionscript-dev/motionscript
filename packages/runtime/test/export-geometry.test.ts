import { describe, expect, it } from "vitest";
import { exportBitrate, exportGeometry, fittedSupersample, MAX_RENDER_AXIS, motionGraphicsBitrate } from "../src/export-geometry";
import { stillFrameSpec } from "../src/still-frame";

describe("motionGraphicsBitrate", () => {
    it("is 0.8 bits per pixel per frame", () => {
        expect(motionGraphicsBitrate(1920, 1080, 60)).toBe(99_532_800);
        expect(motionGraphicsBitrate(1920, 1080, 30)).toBe(49_766_400);
        expect(motionGraphicsBitrate(1280, 720, 24)).toBe(17_694_720);
    });

    it("doubles with the frame rate, which a resolution-only quality level would not", () => {
        expect(motionGraphicsBitrate(1920, 1080, 60)).toBe(2 * motionGraphicsBitrate(1920, 1080, 30));
    });

    it("floors at 2 Mbps so a tiny viewport still gets enough bits", () => {
        expect(motionGraphicsBitrate(64, 64, 10)).toBe(2_000_000);
        expect(motionGraphicsBitrate(1, 1, 1)).toBe(2_000_000);
    });

    it("is capped at 200 Mbps, which 4K at 30 fps is already near", () => {
        expect(motionGraphicsBitrate(3840, 2160, 30)).toBe(199_065_600);
        expect(motionGraphicsBitrate(3840, 2160, 60)).toBe(200_000_000);
        expect(motionGraphicsBitrate(7680, 4320, 60)).toBe(200_000_000);
    });

    it("rounds to a whole number of bits", () => {
        expect(Number.isInteger(motionGraphicsBitrate(1366, 768, 29.97))).toBe(true);
    });
});

describe("exportBitrate", () => {
    it("is motionGraphicsBitrate at high and half of it at standard, for H.264", () => {
        expect(exportBitrate("high", 1920, 1080, 30)).toBe(motionGraphicsBitrate(1920, 1080, 30));
        expect(exportBitrate("standard", 1920, 1080, 30)).toBe(24_883_200);
    });

    it("scales with the frame rate, unlike a resolution-only preset", () => {
        expect(exportBitrate("standard", 1920, 1080, 60)).toBe(2 * exportBitrate("standard", 1920, 1080, 30));
    });

    it("asks less of a more efficient codec", () => {
        expect(exportBitrate("high", 1920, 1080, 30, "av1")).toBe(Math.round(motionGraphicsBitrate(1920, 1080, 30) * 0.4));
    });

    it("keeps the floor and the ceiling", () => {
        expect(exportBitrate("standard", 64, 64, 10)).toBe(2_000_000);
        expect(exportBitrate("high", 7680, 4320, 60)).toBe(200_000_000);
    });
});

describe("exportGeometry", () => {
    it("rounds each axis of the encoded size up to even", () => {
        expect(exportGeometry({ width: 1001, height: 501 }, 1, 2).output).toEqual({ width: 1002, height: 502 });
    });

    it("draws at scale times supersample", () => {
        expect(exportGeometry({ width: 1920, height: 1080 }, 0.5, 2)).toEqual({
            output: { width: 960, height: 540 }, oversample: 2, renderScale: 1,
        });
    });

    it("supersamples less rather than draw past the longest axis a surface may have", () => {
        expect(fittedSupersample(2, { width: 3840, height: 2160 })).toBe(2);
        expect(fittedSupersample(3, { width: 3840, height: 2160 })).toBe(2);
        expect(fittedSupersample(2, { width: MAX_RENDER_AXIS, height: 10 })).toBe(1);
    });
});

describe("stillFrameSpec", () => {
    it("takes the time over the frame, converting with the fps", () => {
        expect(stillFrameSpec({ time: 0.5, frame: 3 }, 10)).toEqual({ kind: "frame", frame: 5 });
        expect(stillFrameSpec({ time: 0.5 }, 24)).toEqual({ kind: "frame", frame: 12 });
    });

    it("rounds a time to the nearest whole frame", () => {
        expect(stillFrameSpec({ time: 0.26 }, 10)).toEqual({ kind: "frame", frame: 3 });
        expect(stillFrameSpec({ time: 0.24 }, 10)).toEqual({ kind: "frame", frame: 2 });
        expect(stillFrameSpec({ time: 0.3 }, 10)).toEqual({ kind: "frame", frame: 3 });
    });

    it("passes first, last and a frame spec straight through, and defaults to the first frame", () => {
        expect(stillFrameSpec(undefined, 10)).toEqual({ kind: "first" });
        expect(stillFrameSpec({}, 10)).toEqual({ kind: "first" });
        expect(stillFrameSpec({ frame: "first" }, 10)).toEqual({ kind: "first" });
        expect(stillFrameSpec({ frame: "last" }, 10)).toEqual({ kind: "last" });
        expect(stillFrameSpec({ frame: 7 }, 10)).toEqual({ kind: "frame", frame: 7 });
        const spec = { kind: "frame", frame: 4 } as const;
        expect(stillFrameSpec({ frame: spec }, 10)).toBe(spec);
        expect(stillFrameSpec({ frame: { kind: "last" } }, 10)).toEqual({ kind: "last" });
    });

    it("hands a negative or non-numeric frame on as it is, for the draw to clamp", () => {
        expect(stillFrameSpec({ frame: -3 }, 10)).toEqual({ kind: "frame", frame: -3 });
        expect(stillFrameSpec({ frame: NaN }, 10)).toEqual({ kind: "frame", frame: NaN });
    });

    it("maps a negative time to a negative frame and a NaN time to NaN", () => {
        expect(stillFrameSpec({ time: -0.5 }, 10)).toEqual({ kind: "frame", frame: -5 });
        expect(stillFrameSpec({ time: NaN }, 10)).toEqual({ kind: "frame", frame: NaN });
    });

});
