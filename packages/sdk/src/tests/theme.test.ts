import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { checkTheme, compileTheme, mergeTheme, seriesColor, slugId, THEME_COLOR_NAMES, THEME_TEXT_NAMES, ThemeError, themeColor, type Theme } from "../theme";
import { validate } from "./json-schema";
import { MOTIONSCRIPT } from "./theme-fixture";

const here = dirname(fileURLToPath(import.meta.url));
const schema = JSON.parse(readFileSync(resolve(here, "../../theme.schema.json"), "utf8")) as Record<string, unknown>;

const minimal = (over: Partial<Theme> = {}): Theme => ({
    format: 1,
    id: "plain",
    name: "Plain",
    colors: [{ id: "ink", name: "Ink", value: "#111111" }],
    fonts: [{ id: "sans", family: "Inter", weights: [400], source: "bundled" }],
    text: [{ id: "body", name: "Body", font: "sans", fontSize: 40, color: "ink" }],
    ...over,
});

describe("compileTheme", () => {
    it("projects colours and text styles onto the engine's tokens, in the first mode by default", () => {
        const tokens = compileTheme(MOTIONSCRIPT);
        expect(tokens.colors).toEqual({
            "coral-500": "#E96767", "blue-500": "#4673CF", paper: "#FBFBFB", ink: "#202020", muted: "#6B6B6B",
            accent: "#E96767", primary: "#4673CF",
            "series-1": "#4673CF", "series-2": "#4673CF", "series-3": "#6B6B6B",
        });
        expect(tokens.typography?.title).toEqual({ fontFamily: "DM Serif Display", fontSize: 140, fontWeight: 400, letterSpacing: -2, lineHeight: 1.05, fill: "ink" });
        expect(tokens.typography?.default).toEqual({ fontFamily: "DM Sans", fontSize: 48, lineHeight: 1.35, fill: "ink" });
        expect(tokens.typography?.default).not.toBe(tokens.typography?.body);
    });

    it("picks another mode, aliases following it", () => {
        const { colors } = compileTheme(MOTIONSCRIPT, { mode: "dark" });
        expect(colors).toMatchObject({ paper: "#1B1B1B", ink: "#EDEDED", primary: "#5B84D6", accent: "#E96767", "series-1": "#5B84D6" });
    });

    it("fills a value that does not name the mode from the first mode", () => {
        const theme = minimal({
            modes: [{ id: "light", name: "Light" }, { id: "dark", name: "Dark" }],
            colors: [{ id: "ink", name: "Ink", value: { light: "#111111" } }],
        });
        expect(compileTheme(theme, { mode: "dark" }).colors).toEqual({ ink: "#111111" });
    });

    it("follows an alias of an alias", () => {
        const theme = minimal({ colors: [
            { id: "a", name: "A", value: "{b}" },
            { id: "b", name: "B", value: "{ink}" },
            { id: "ink", name: "Ink", value: "rebeccapurple" },
        ] });
        expect(compileTheme(theme).colors).toEqual({ a: "rebeccapurple", b: "rebeccapurple", ink: "rebeccapurple" });
    });

    it("throws on an alias cycle, naming it, never painting black", () => {
        const theme = minimal({ colors: [
            { id: "ink", name: "Ink", value: "{a}" },
            { id: "a", name: "A", value: "{b}" },
            { id: "b", name: "B", value: "{a}" },
        ] });
        expect(() => compileTheme(theme)).toThrow(ThemeError);
        expect(() => compileTheme(theme)).toThrow(/cycle: .*a → b → a/);
    });

    it("aliases per mode: each mode may point somewhere else, and an alias of a per-mode colour follows the mode", () => {
        const theme = minimal({
            modes: [{ id: "light", name: "Light" }, { id: "dark", name: "Dark" }],
            colors: [
                { id: "coral-500", name: "Coral", value: "#E96767" },
                { id: "coral-300", name: "Coral 300", value: "#F2A0A0" },
                { id: "paper", name: "Paper", value: { light: "#FBFBFB", dark: "#1B1B1B" } },
                { id: "accent", name: "Accent", value: { light: "{coral-500}", dark: "{coral-300}" } },
                { id: "ground", name: "Ground", value: "{paper}" },
                { id: "ink", name: "Ink", value: { light: "#111111", dark: "#EEEEEE" } },
                { id: "hero", name: "Hero", value: "{accent}" },
            ],
            roles: { background: "ground", series: ["hero", "ink"] },
        });
        expect(compileTheme(theme).colors).toMatchObject({ accent: "#E96767", ground: "#FBFBFB", hero: "#E96767", "series-1": "#E96767", "series-2": "#111111" });
        expect(compileTheme(theme, { mode: "dark" }).colors).toMatchObject({ accent: "#F2A0A0", ground: "#1B1B1B", hero: "#F2A0A0", "series-1": "#F2A0A0", "series-2": "#EEEEEE" });
        expect(checkTheme(theme)).toEqual([]);
    });

    it("refuses a theme whose alias breaks in one mode only, in every mode", () => {
        const theme = minimal({
            modes: [{ id: "light", name: "Light" }, { id: "dark", name: "Dark" }],
            colors: [{ id: "ink", name: "Ink", value: { light: "#111111", dark: "{nowhere}" } }],
        });
        expect(() => compileTheme(theme)).toThrow(ThemeError);
        expect(() => compileTheme(theme, { mode: "dark" })).toThrow(/"\{nowhere\}", which is no colour/);
        expect(checkTheme(theme)).toEqual([expect.objectContaining({ severity: "error", path: "colors[0].value" })]);
    });

    it("throws on an alias to no colour", () => {
        expect(() => compileTheme(minimal({ colors: [{ id: "ink", name: "Ink", value: "{nowhere}" }] }))).toThrow(/"\{nowhere\}", which is no colour/);
    });

    it("throws on a mode the theme lacks", () => {
        expect(() => compileTheme(MOTIONSCRIPT, { mode: "sepia" })).toThrow(/No mode "sepia"; the modes are light, dark/);
        expect(() => compileTheme(minimal(), { mode: "dark" })).toThrow(/has no modes/);
    });

    it("leaves typography.default out without roles.text", () => {
        expect(compileTheme(minimal()).typography).toEqual({ body: { fontFamily: "Inter", fontSize: 40, fill: "ink" } });
    });

    it("merges the theme it extends: lists by id with the child winning, maps key by key", () => {
        const base: Theme = { ...MOTIONSCRIPT, id: "coral-dot", name: "Coral Dot", revision: 3 };
        const child: Theme = {
            format: 1,
            id: "ours",
            name: "Ours",
            extends: "coral-dot",
            colors: [
                { id: "coral-500", name: "Coral", value: "#FF0000" },
                { id: "sea", name: "Sea", value: "#00AAFF" },
            ],
            text: [{ id: "title", name: "Title", font: "sans", fontSize: 100, color: "sea" }],
            roles: { accent: "sea" },
            avoid: ["drop shadows"],
        };
        const merged = mergeTheme(base, child);
        expect(merged.id).toBe("ours");
        expect(merged.revision).toBeUndefined();
        expect(merged.extends).toBeUndefined();
        expect(merged.colors.map((c) => c.id)).toEqual(["coral-500", "blue-500", "paper", "ink", "muted", "accent", "primary", "sea"]);
        expect(merged.roles).toMatchObject({ background: "paper", text: "body", accent: "sea" });
        expect(merged.avoid).toEqual(["gradients on type", "drop shadows"]);

        const tokens = compileTheme(child, { base });
        expect(tokens.colors).toMatchObject({ "coral-500": "#FF0000", accent: "#FF0000", sea: "#00AAFF", paper: "#FBFBFB" });
        expect(tokens.typography?.title).toEqual({ fontFamily: "DM Sans", fontSize: 100, fill: "sea" });
        expect(tokens.typography?.default).toEqual({ fontFamily: "DM Sans", fontSize: 48, lineHeight: 1.35, fill: "ink" });
    });

    it("needs the base it extends, one level deep", () => {
        const child = minimal({ id: "child", extends: "plain" });
        expect(() => compileTheme(child)).toThrow(/extends "plain", which was not given/);
        const deep = minimal({ extends: "root" });
        expect(() => compileTheme(child, { base: deep })).toThrow(/a theme extends one level only/);
    });
});

describe("checkTheme", () => {
    it("finds nothing in a sound theme", () => {
        expect(checkTheme(MOTIONSCRIPT)).toEqual([]);
    });

    it("reports duplicate ids, unknown references and strings that are not colours", () => {
        const issues = checkTheme(minimal({
            colors: [
                { id: "ink", name: "Ink", value: "#111111" },
                { id: "ink", name: "Ink again", value: "#222222" },
                { id: "smoke", name: "Smoke", value: "not-a-colour" },
            ],
            text: [
                { id: "body", name: "Body", font: "serif", color: "paper" },
                { id: "title", name: "Title", font: "sans", fontFamily: "Inter" } as never,
            ],
            roles: { background: "paper", text: "caption", series: ["ink", "nope"] },
            rules: [{ kind: "maxPerFrame", color: "accent", max: 1 }, { kind: "sparkle" } as never],
        }));
        const at = (path: string) => issues.filter((i) => i.path === path).map((i) => i.severity);
        expect(at("colors[1].id")).toEqual(["error"]);
        expect(at("colors[2].value")).toEqual(["error"]);
        expect(at("text[0].font")).toEqual(["error"]);
        expect(at("text[0].color")).toEqual(["error"]);
        expect(at("text[1].fontFamily")).toEqual(["error"]);
        expect(at("roles.background")).toEqual(["error"]);
        expect(at("roles.text")).toEqual(["error"]);
        expect(at("roles.series[1]")).toEqual(["error"]);
        expect(at("rules[0].color")).toEqual(["error"]);
        expect(at("rules[1]")).toEqual(["warning"]);
    });

    it("reports an alias cycle and a missing alias target without throwing", () => {
        const issues = checkTheme(minimal({ colors: [
            { id: "ink", name: "Ink", value: "{ink}" },
            { id: "lost", name: "Lost", value: "{gone}" },
        ] }));
        expect(issues.map((i) => i.message)).toEqual([
            expect.stringMatching(/"ink" aliases round a cycle/),
            expect.stringMatching(/"lost" aliases "\{gone\}"/),
        ]);
    });

    it("reports per-mode values in a theme with no modes, and modes it does not list", () => {
        expect(checkTheme(minimal({ colors: [{ id: "ink", name: "Ink", value: { dark: "#000000" } }] })).map((i) => i.path)).toContain("colors[0].value");
        const issues = checkTheme({ ...MOTIONSCRIPT, colors: [...MOTIONSCRIPT.colors, { id: "sepia", name: "Sepia", value: { light: "#704214", sepia: "#704214" } }] });
        expect(issues.map((i) => i.path)).toEqual([`colors[${MOTIONSCRIPT.colors.length}].value.sepia`]);
    });

    it("reports an extends chain deeper than one level and a base that does not match", () => {
        const child = minimal({ id: "child", extends: "plain" });
        expect(checkTheme(child, { base: minimal({ extends: "root" }) }).map((i) => i.message)).toEqual([expect.stringMatching(/one level only/)]);
        expect(checkTheme(child, { base: minimal({ id: "other" }) }).map((i) => i.message)).toEqual([expect.stringMatching(/the base given is "other"/)]);
    });

    it("checks references against the merged theme", () => {
        const child = minimal({ id: "child", extends: "plain", colors: [], text: [{ id: "title", name: "Title", font: "sans", color: "ink" }] });
        expect(checkTheme(child, { base: minimal() })).toEqual([]);
    });

    it("checks the default styles map: a type key and a saved style id each", () => {
        expect(checkTheme(minimal({ components: { "charts.bar": "minimal-bars" } }))).toEqual([]);
        const issues = checkTheme(minimal({ components: { "charts.line": "", "charts.pie": "Pie Style", "": "x" } as Record<string, string> }));
        expect(issues).toEqual(expect.arrayContaining([
            expect.objectContaining({ severity: "error", path: "components.charts.line" }),
            expect.objectContaining({ severity: "warning", path: "components.charts.pie" }),
            expect.objectContaining({ severity: "error", path: "components" }),
        ]));
    });

    it("reports a format it cannot read and a missing list", () => {
        const issues = checkTheme({ format: 2, id: "x", name: "X", colors: [] } as never);
        expect(issues.map((i) => i.path)).toEqual(["format", "text"]);
    });
});

describe("conventional names", () => {
    it("are what a compiled theme defines when its entries use them", () => {
        const tokens = compileTheme(MOTIONSCRIPT, { mode: "light" });
        for (const name of ["ink", "muted", "accent", "primary"]) expect(THEME_COLOR_NAMES).toContain(name);
        expect(tokens.colors?.[seriesColor(1)]).toBe(tokens.colors?.primary);
        for (const name of ["title", "body", "label", "figure"]) expect(THEME_TEXT_NAMES).toContain(name);
    });

    it("writes a kit default as a token with its literal fallback", () => {
        expect(themeColor("surface", "#15130e")).toBe("var(--surface, #15130e)");
    });
});

describe("slugId", () => {
    it("slugs a name, adding -2, -3 on a clash", () => {
        expect(slugId("Sea blue")).toBe("sea-blue");
        expect(slugId("  Crème Brûlée!! ")).toBe("creme-brulee");
        expect(slugId("Sea blue", ["sea-blue"])).toBe("sea-blue-2");
        expect(slugId("Sea blue", new Set(["sea-blue", "sea-blue-2"]))).toBe("sea-blue-3");
        expect(slugId("***")).toBe("untitled");
    });
});

describe("theme.schema.json", () => {
    it("lists every field of a Theme, and no other", () => {
        const fields: Record<keyof Theme, true> = {
            format: true, id: true, name: true, revision: true, extends: true, description: true, tags: true,
            modes: true, colors: true, fonts: true, text: true, roles: true, motion: true, assets: true,
            rules: true, avoid: true, guide: true, components: true,
        };
        expect(Object.keys(schema.properties as object).sort()).toEqual(Object.keys(fields).sort());
    });

    it("accepts the example theme and rejects a broken one", () => {
        expect(validate(schema, MOTIONSCRIPT)).toEqual([]);
        expect(validate(schema, { ...MOTIONSCRIPT, colour: [] })).toEqual(["$.colour: not allowed"]);
        expect(validate(schema, { ...MOTIONSCRIPT, rules: [{ kind: "sparkle" }] })).toEqual(["$.rules[0]: matches 0 of oneOf, not 1"]);
    });

    // The built-in themes the CLI ships are the format's largest corpus.
    const builtIns = resolve(here, "../../../cli/themes");
    it.each(readdirSync(builtIns).filter((f) => f.endsWith(".theme.json")))("accepts and compiles the built-in %s", (file) => {
        const theme = JSON.parse(readFileSync(resolve(builtIns, file), "utf8")) as Theme;
        expect(validate(schema, theme)).toEqual([]);
        expect(checkTheme(theme)).toEqual([]);
        expect(compileTheme(theme).typography?.default).toBeDefined();
    });
});
