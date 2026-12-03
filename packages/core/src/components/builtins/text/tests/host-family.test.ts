import { afterEach, describe, expect, it } from "vitest";

import { declareGlyphAssets, measureGlyphs, richRuns, type TextSource, type TextValues } from "@/components/builtins/text/text-layout";
import { setHostTextFamily } from "@/components/builtins/text/text-defaults";
import type { MeasureContext2D } from "@/render/measure-context";

/**
 * Text with no family of its own is drawn in the host's (`requireFontFamily`), so measuring it and declaring its face
 * must use the same one: measured with no family, the shaper was handed `undefined` and the track failed to build; not
 * declared, the host's face was never loaded.
 */

const values = (fontFamily?: string): TextValues => ({
    fontFamily: fontFamily as string,
    fontSize: 20,
    fontWeight: 400,
    fontStyle: "normal",
    letterSpacing: 0,
    lineHeight: 1.2,
    textAlign: "left",
    verticalAlign: "top",
    textDecoration: "none",
    textCase: "none",
    minFontSize: 8,
    fill: [],
    stroke: [],
    start: 0,
    end: 1,
    width: "hug",
    height: "hug",
} as unknown as TextValues);

const source: TextSource = { text: "hello", wraps: false, glyphPath: null, runs: [] };

function recordingScope(): { scope: MeasureContext2D; families: unknown[] } {
    const families: unknown[] = [];
    const scope = {
        measureText: (_text: string, fontSize: number, fontFamily: string) => {
            families.push(fontFamily);
            return { width: fontSize, height: fontSize };
        },
    } as unknown as MeasureContext2D;
    return { scope, families };
}

describe("text set in the host's family", () => {
    afterEach(() => setHostTextFamily(""));

    it("is measured in the host's family when it names none", () => {
        setHostTextFamily("Inter");
        const { scope, families } = recordingScope();
        measureGlyphs(values(), source, {}, scope);
        expect(families).toEqual(["Inter"]);
    });

    it("declares the host's face, so it loads before layout", () => {
        setHostTextFamily("Inter");
        const fonts: Array<[string, number]> = [];
        declareGlyphAssets(values(), source, { font: (family: string, weight: number) => fonts.push([family, weight]), fill: () => undefined } as never);
        expect(fonts).toEqual([["Inter", 400]]);
    });

    it("keeps a family the text names over the host's", () => {
        setHostTextFamily("Inter");
        const { scope, families } = recordingScope();
        measureGlyphs(values("Lora"), source, {}, scope);
        expect(families).toEqual(["Lora"]);
    });

    it("gives rich text's spans the host's family when the node names none", () => {
        setHostTextFamily("Inter");
        const runs = richRuns({ ...values(), spans: [{ text: "a" }] } as never);
        expect(runs[0].fontFamily).toBe("Inter");
    });
});
