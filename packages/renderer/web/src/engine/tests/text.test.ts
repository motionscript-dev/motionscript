import { describe, expect, it } from "vitest";
import type { WgpuStorageAdapter } from "../storage";
import { measureContextFor } from "../text";

/** A shaper whose one line holds three carets, 10px apart. */
const shaper = {
    register_font() {},
    measure_text: () => [20, 12],
    text_block: () => new Float32Array([20, 12, 1, 0, 2, -6, 6, 3, -10, 0, 10]),
};

const storage = { fonts: [], onFont() {}, createShaper: () => shaper } as unknown as WgpuStorageAdapter;

describe("measureContextFor", () => {
    it("answers a session's caret question, not only its sizes", () => {
        const measurer = measureContextFor(storage);
        expect(measurer.measureText("ab", 12, "Inter")).toEqual({ width: 20, height: 12 });
        expect(measurer.layoutTextBlock({ text: "ab", fontSize: 12, fontFamily: "Inter" })).toEqual({
            width: 20,
            height: 12,
            lines: [{ start: 0, end: 2, top: -6, bottom: 6, carets: [-10, 0, 10] }],
        });
    });
});
