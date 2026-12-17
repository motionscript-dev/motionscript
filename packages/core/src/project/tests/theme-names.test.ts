import { describe, expect, it } from "vitest";
import { parseColor, themeScope } from "@/attributes/shape/fill/color/parser";
import { seriesColor, THEME_COLOR_NAMES, THEME_TEXT_NAMES, themeColor } from "../theme-names";

describe("conventional theme names", () => {
    it("lists the colour and text names kits name", () => {
        expect(THEME_COLOR_NAMES).toEqual(["background", "surface", "ink", "muted", "primary", "secondary", "accent", "rule"]);
        expect(THEME_TEXT_NAMES).toEqual(["title", "heading", "body", "label", "figure"]);
    });

    it("names data series from 1", () => {
        expect(seriesColor(1)).toBe("series-1");
        expect(seriesColor(12)).toBe("series-12");
        expect(() => seriesColor(0)).toThrow(RangeError);
        expect(() => seriesColor(1.5)).toThrow(RangeError);
    });
});

describe("themeColor", () => {
    it("writes the var() form parseColor reads", () => {
        expect(themeColor("surface", "#15130e")).toBe("var(--surface, #15130e)");
        expect(themeColor(seriesColor(2), themeColor("primary", "white/15"))).toBe("var(--series-2, var(--primary, white/15))");
    });

    it("renders as its fallback with no theme, and as the theme's token with one", () => {
        const value = themeColor("rule", "#2c2820");
        expect(parseColor(value)).toEqual(parseColor("#2c2820"));
        expect(parseColor(value, themeScope({ colors: { rule: "#ff0000" } }))).toEqual(parseColor("#ff0000"));
    });

    it("refuses a name parseColor could not read back", () => {
        expect(() => themeColor("Surface", "#000")).toThrow(TypeError);
        expect(() => themeColor("a b", "#000")).toThrow(TypeError);
        expect(() => themeColor("", "#000")).toThrow(TypeError);
    });
});
