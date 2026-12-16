import { describe, expect, it } from "vitest";
import { fillOps, parseColor, Registry, type ThemeTokens } from "@motionscript/sdk";
import { withTheme } from "@motionscript/core";
import { NODES } from "../nodes";

const registry = new Registry({ nodes: NODES });

const THEME: ThemeTokens = {
    colors: { muted: "#010101", primary: "#020202", ink: "#030303", accent: "#040404", rule: "#050505", secondary: "#060606", "series-1": "#070707", background: "#080808" },
};

type Props = Record<string, unknown>;
const make = (key: string, theme?: ThemeTokens): Props =>
    withTheme(theme, () => new (registry.node(key)!.ctor as unknown as new (props: object) => Props)({}));
const strokeFill = (props: Props, key = "stroke") => (props[key] as { fill: unknown }[])[0].fill;

/** What each default reads, the theme's colour, and the literal it falls back to. */
const CASES: [string, (props: Props) => unknown, string, string][] = [
    ["numberLine", (p) => strokeFill(p), "#010101", "#9ca3af"],
    ["axes2d", (p) => p.labelColor, "#010101", "#9ca3af"],
    ["numberPlane", (p) => strokeFill(p, "gridStroke"), "#050505", "#3b4658"],
    ["polarPlane", (p) => strokeFill(p, "gridStroke"), "#050505", "#3b4658"],
    ["functionPlot", (p) => strokeFill(p), "#020202", "#58a6ff"],
    ["vectorArrow", (p) => strokeFill(p), "#030303", "#e5e7eb"],
    ["plotPoint", (p) => p.labelColor, "#030303", "#e5e7eb"],
    ["emphasisMark", (p) => strokeFill(p), "#040404", "#facc15"],
    ["tangentLine", (p) => strokeFill(p), "#060606", "#f59e0b"],
    ["sampleSpace", (p) => strokeFill(p), "#080808", "#0b0d12"],
];

const asColor = (value: unknown, color: string) =>
    Array.isArray(value) && typeof value[0] === "number" ? parseColor(color) : fillOps.resolve(color);

describe("math defaults under a theme", () => {
    it.each(CASES)("%s takes the theme's colour, else its own", (key, read, themed, literal) => {
        const inTheme = read(make(key, THEME));
        expect(inTheme).toEqual(asColor(inTheme, themed));
        const bare = read(make(key));
        expect(bare).toEqual(asColor(bare, literal));
    });
});
