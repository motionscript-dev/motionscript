import { describe, expect, it } from "vitest";
import {
    checkTheme, compileTheme, detectThemeFormat, fromDesignSystem, fromDtcg, fromFigmaVariables, googleFontsUrl, themeSheet,
    toDesignSystem, toDtcg, toFigmaVariables, toFrameMd, type Theme,
} from "../theme";
import { MOTIONSCRIPT } from "./theme-fixture";

const lower = (colors: Record<string, unknown> | undefined) => Object.fromEntries(Object.entries(colors ?? {}).map(([k, v]) => [k, String(v).toLowerCase()]));

/** What a round trip must keep: every mode's compiled colours and type, the modes, and which colours are aliases. */
function expectSameLook(back: Theme, theme: Theme, options: { roles?: boolean } = {}) {
    const series = (colors: Record<string, unknown> | undefined) => (options.roles === false ? Object.fromEntries(Object.entries(colors ?? {}).filter(([k]) => !k.startsWith("series-"))) : colors);
    expect(checkTheme(back).filter((i) => i.severity === "error")).toEqual([]);
    expect(back.modes?.map((m) => m.id)).toEqual(theme.modes?.map((m) => m.id));
    for (const mode of theme.modes?.map((m) => m.id) ?? [undefined]) {
        const [a, b] = [compileTheme(back, { mode }), compileTheme(theme, { mode })];
        expect(lower(series(a.colors))).toEqual(lower(series(b.colors)));
        expect(a.typography).toEqual(b.typography);
    }
    const aliases = (t: Theme) => t.colors.filter((c) => typeof c.value === "string" && c.value.startsWith("{")).map((c) => [c.id, c.value]);
    expect(aliases(back)).toEqual(aliases(theme));
    expect(back.fonts?.map((f) => f.family)).toEqual(theme.fonts?.map((f) => f.family));
}

describe("design-system tokens.json", () => {
    it("round-trips a theme: colours with usage, modes, aliases, text styles, fonts, roles, motion and guide", () => {
        const tokens = toDesignSystem(MOTIONSCRIPT);
        expect(tokens.colors.find((c) => c.id === "accent")).toEqual({ id: "accent", name: "Accent", value: "#e96767", alias: "coral-500" });
        expect(tokens.colors.find((c) => c.id === "paper")).toMatchObject({ value: "#fbfbfb", values: { light: "#FBFBFB", dark: "#1B1B1B" } });
        expect(tokens.typography[0]).toMatchObject({ id: "title", fontFamily: "DM Serif Display", fontSize: 140, color: "ink", usage: "Five words or fewer." });
        const back = fromDesignSystem(JSON.parse(JSON.stringify(tokens)));
        expectSameLook(back, MOTIONSCRIPT);
        expect(back).toMatchObject({ id: "motionscript", name: "Motionscript", roles: MOTIONSCRIPT.roles, motion: MOTIONSCRIPT.motion, guide: MOTIONSCRIPT.guide, avoid: MOTIONSCRIPT.avoid });
        expect(back.colors[0]).toEqual({ ...MOTIONSCRIPT.colors[0], value: "#e96767" });
        expect(detectThemeFormat(tokens)).toBe("design-system");
    });

    it("reads a looser file: maps by name, px and em strings, families with no font list, literal text colours", () => {
        const theme = fromDesignSystem({
            name: "Acme",
            colors: { Background: "#ffffff", Ink: { hex: "#111111", description: "Text." }, "Signal Red": "#d22" },
            typography: [
                { name: "Heading", fontFamily: "Inter", fontSize: "48px", fontWeight: 700, lineHeight: "56px", letterSpacing: "-0.02em", color: "Ink" },
                { name: "Body", family: "Inter", size: 20, weight: 400, color: "#333333" },
            ],
        });
        expect(theme).toMatchObject({ id: "acme", name: "Acme", roles: { background: "background", foreground: "ink", text: "body" } });
        expect(theme.colors.map((c) => c.id)).toEqual(["background", "ink", "signal-red", "body-text"]);
        expect(theme.colors[1].usage).toBe("Text.");
        expect(theme.fonts).toEqual([{ id: "inter", family: "Inter", weights: [400, 700], source: "google" }]);
        expect(theme.text[0]).toMatchObject({ id: "heading", font: "inter", fontSize: 48, lineHeight: 56 / 48, letterSpacing: -0.96, color: "ink" });
        expect(theme.text[1]).toMatchObject({ color: "body-text" });
        expect(checkTheme(theme)).toEqual([]);
    });
});

describe("DTCG", () => {
    it("writes colours as sRGB objects in the chosen mode, aliases as references, every mode in extensions", () => {
        const tokens = toDtcg(MOTIONSCRIPT, { mode: "dark" }) as Record<string, Record<string, Record<string, unknown>>>;
        expect(tokens.color.paper.$value).toEqual({ colorSpace: "srgb", components: [0.1059, 0.1059, 0.1059], alpha: 1, hex: "#1b1b1b" });
        expect(tokens.color.accent.$value).toBe("{color.coral-500}");
        expect(tokens.color["coral-500"].$description).toBe("The logo's dot. Never a background.");
        expect(tokens.text.title.$value).toMatchObject({ fontFamily: "{font.display}", fontSize: { value: 140, unit: "px" }, letterSpacing: { value: -2, unit: "px" } });
        expect(tokens.font.display.$value).toEqual(["DM Serif Display", "Georgia"]);
        expect(detectThemeFormat(tokens)).toBe("dtcg");
    });

    it("round-trips a theme through one file, modes included", () => {
        const back = fromDtcg(JSON.parse(JSON.stringify(toDtcg(MOTIONSCRIPT))));
        expectSameLook(back, MOTIONSCRIPT);
        expect(back).toMatchObject({ id: "motionscript", rules: MOTIONSCRIPT.rules, components: MOTIONSCRIPT.components, roles: MOTIONSCRIPT.roles });
        expect(back.colors[0]).toMatchObject({ id: "coral-500", name: "Coral", group: "Base", usage: "The logo's dot. Never a background." });
        expect(back.fonts?.[1]).toEqual(MOTIONSCRIPT.fonts?.[1]);
    });

    it("reads a plain DTCG file: nested groups, inherited $type, string colours, references", () => {
        const theme = fromDtcg({
            color: {
                $type: "color",
                blue: { 500: { $value: "#3366ff", $description: "Blue." }, 700: { $value: "#1133aa" } },
                background: { $value: "#ffffff" },
                accent: { $value: "{color.blue.500}" },
            },
            typography: {
                body: { $type: "typography", $value: { fontFamily: ["Inter", "sans-serif"], fontSize: "18px", fontWeight: 400, lineHeight: 1.5, letterSpacing: "0.5px" } },
            },
        });
        expect(theme.colors.map((c) => [c.id, c.value, c.group])).toEqual([
            ["blue-500", "#3366ff", "blue"], ["blue-700", "#1133aa", "blue"], ["background", "#ffffff", undefined], ["accent", "{blue-500}", undefined],
        ]);
        expect(theme.text).toEqual([{ id: "body", name: "Body", font: "inter", fontSize: 18, fontWeight: 400, letterSpacing: 0.5, lineHeight: 1.5 }]);
        expect(theme.roles).toMatchObject({ background: "background", accent: "accent", text: "body" });
        expect(compileTheme(theme).colors).toMatchObject({ accent: "#3366ff" });
    });
});

describe("Figma variables", () => {
    it("writes one collection with a mode per theme mode, colours 0–1, aliases as VARIABLE_ALIAS", () => {
        const { meta } = toFigmaVariables(MOTIONSCRIPT);
        const [collection] = Object.values(meta.variableCollections);
        expect(collection.modes).toEqual([{ modeId: "1:0", name: "Light" }, { modeId: "1:1", name: "Dark" }]);
        const named = (name: string) => Object.values(meta.variables).find((v) => v.name === name)!;
        expect(named("color/paper").valuesByMode["1:1"]).toEqual({ r: 27 / 255, g: 27 / 255, b: 27 / 255, a: 1 });
        expect(named("color/accent").valuesByMode["1:0"]).toEqual({ type: "VARIABLE_ALIAS", id: named("color/coral-500").id });
        expect(named("text/title/fontSize").valuesByMode["1:0"]).toBe(140);
        expect(named("text/title/fontFamily").valuesByMode["1:0"]).toEqual({ type: "VARIABLE_ALIAS", id: named("font/display").id });
        expect(detectThemeFormat({ meta })).toBe("figma");
    });

    it("round-trips colours, modes, aliases, text styles and fonts", () => {
        const back = fromFigmaVariables(JSON.parse(JSON.stringify(toFigmaVariables(MOTIONSCRIPT))));
        // Figma variables have nowhere for roles: the series come back guessed away, the text role from "body".
        expectSameLook(back, MOTIONSCRIPT, { roles: false });
        expect(back.colors[0]).toMatchObject({ id: "coral-500", name: "Coral 500", usage: "The logo's dot. Never a background." });
    });

    it("reads a primitives collection aliased by a light/dark one, as Figma files are often laid out", () => {
        const theme = fromFigmaVariables({
            variableCollections: [
                { id: "c1", name: "Primitives", modes: [{ modeId: "m0", name: "Value" }], defaultModeId: "m0" },
                { id: "c2", name: "Semantic", modes: [{ modeId: "l", name: "Light" }, { modeId: "d", name: "Dark" }], defaultModeId: "l" },
            ],
            variables: [
                { id: "v1", name: "Gray/900", variableCollectionId: "c1", resolvedType: "COLOR", valuesByMode: { m0: { r: 0.1, g: 0.1, b: 0.1, a: 1 } } },
                { id: "v2", name: "Gray/50", variableCollectionId: "c1", resolvedType: "COLOR", valuesByMode: { m0: { r: 0.98, g: 0.98, b: 0.98, a: 1 } } },
                { id: "v3", name: "Background", variableCollectionId: "c2", resolvedType: "COLOR", valuesByMode: { l: { type: "VARIABLE_ALIAS", id: "v2" }, d: { type: "VARIABLE_ALIAS", id: "v1" } } },
                { id: "v4", name: "Spacing/4", variableCollectionId: "c1", resolvedType: "FLOAT", valuesByMode: { m0: 16 } },
            ],
        });
        expect(theme.modes).toEqual([{ id: "light", name: "Light" }, { id: "dark", name: "Dark" }]);
        expect(theme.colors.map((c) => [c.id, c.value, c.group])).toEqual([
            ["gray-900", "#1a1a1a", "Gray"], ["gray-50", "#fafafa", "Gray"], ["background", { light: "{gray-50}", dark: "{gray-900}" }, undefined],
        ]);
        expect(compileTheme(theme, { mode: "dark" }).colors).toMatchObject({ background: "#1a1a1a" });
        expect(theme.name).toBe("Semantic");
    });
});

describe("themeSheet", () => {
    it("is one self-contained HTML page: swatches, specimens in their fonts, roles, motion, rules and the guide", () => {
        const html = themeSheet(MOTIONSCRIPT, { mode: "dark" });
        expect(html.startsWith("<!DOCTYPE html>")).toBe(true);
        expect(html).toContain('<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=DM+Serif+Display:wght@400&amp;family=DM+Sans:ital,wght@0,400;0,500;0,700;1,400;1,500;1,700&amp;display=swap">');
        expect(html).toContain("#1b1b1b");
        expect(html).toContain("Dark mode");
        expect(html).toContain("&#39;DM Serif Display&#39;, &#39;Georgia&#39;, sans-serif");
        expect(html).toContain("The logo&#39;s dot. Never a background.");
        expect(html).toContain("→ coral-500");
        expect(html).toContain("<code>accent</code>");
        expect(html).toContain("At most 1 visible node paints");
        expect(html).toContain("<h3>Intent</h3>");
        expect(html).not.toMatch(/<script/i);
    });

    it("links only Google fonts", () => {
        expect(googleFontsUrl([{ id: "x", family: "Local", weights: [400], source: "bundled" }])).toBeUndefined();
    });
});

describe("toFrameMd", () => {
    it("writes front matter with colours per mode and the type scale, then a Markdown body", () => {
        const md = toFrameMd(MOTIONSCRIPT);
        const [, front, body] = md.split(/^---$/m);
        expect(front).toContain('name: "Motionscript"');
        expect(front).toContain('modes: ["light","dark"]');
        expect(front).toMatch(/colors:\n {2}light:\n {4}coral-500: "#e96767"/);
        expect(front).toMatch(/ {2}dark:\n[\s\S]* {4}paper: "#1b1b1b"/);
        expect(front).toMatch(/typography:\n {2}title:\n {4}fontFamily: "DM Serif Display"\n {4}fontSize: 140/);
        expect(body).toContain("## Color Palette");
        expect(body).toContain("### Dark Mode");
        expect(body).toContain("## Rules");
    });
});
