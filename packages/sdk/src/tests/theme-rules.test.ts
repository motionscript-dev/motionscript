import { describe, expect, it } from "vitest";
import { checkThemeRules, contrastRatio, paintsOf, type Theme, type ThemeRule, type ThemeRuleFrame, type ThemeRuleNode } from "../theme";
import { MOTIONSCRIPT } from "./theme-fixture";

const withRules = (...rules: ThemeRule[]): Theme => ({ ...MOTIONSCRIPT, rules });
const box = (x: number, y: number, width: number, height: number) => ({ x, y, width, height });
const frame = (nodes: ThemeRuleFrame["nodes"], over: Partial<ThemeRuleFrame> = {}): ThemeRuleFrame => ({ frame: 30, seconds: 1, width: 1920, height: 1080, nodes, ...over });

describe("checkThemeRules", () => {
    it("maxPerFrame: counts visible nodes painting the colour, by name, alias or literal", () => {
        const nodes: ThemeRuleNode[] = [
            { ref: "nodes[1]", fill: "accent" },
            { ref: "nodes[2]", fill: "coral-500" },
            { ref: "nodes[3]", fill: "#e96767" },
            { ref: "nodes[4]", fill: "accent" },
            { ref: "nodes[5]", fill: "ink" },
        ];
        const shown = (ref: string, opacity = 1) => ({ ref, bounds: box(100, 100, 200, 200), opacity });
        const { issues } = checkThemeRules({
            theme: withRules({ kind: "maxPerFrame", color: "accent", max: 1 }),
            nodes,
            frames: [
                frame([shown("nodes[1]"), shown("nodes[5]")], { frame: 0 }),
                frame([shown("nodes[1]"), shown("nodes[2]"), shown("nodes[3]"), shown("nodes[4]", 0), shown("nodes[5]")], { frame: 60, seconds: 2 }),
            ],
        });
        expect(issues).toEqual([expect.objectContaining({
            rule: "maxPerFrame", ruleIndex: 0, path: "nodes[2]", frame: 60,
            message: expect.stringMatching(/^At 2\.00s \(frame 60\), 3 nodes paint with "accent" \(nodes\[1\], nodes\[2\], nodes\[3\]\); the theme allows 1\./),
            fix: expect.any(String),
        })]);
    });

    it("onlyFonts: a family set on a node that the theme's fonts (or their fallbacks) lack", () => {
        const { issues } = checkThemeRules({
            theme: withRules({ kind: "onlyFonts" }),
            nodes: [
                { ref: "a", text: "Hi", fontFamily: "DM Sans" },
                { ref: "b", text: "Hi", fontFamily: "georgia" },
                { ref: "c", text: "Hi", fontFamily: "Comic Sans MS", label: "the text c" },
                { ref: "d", text: "Hi" },
            ],
        });
        expect(issues).toEqual([expect.objectContaining({ path: "c.props.fontFamily", message: 'The text c is set in "Comic Sans MS", which is not one of the theme\'s fonts.', fix: expect.stringMatching(/"variant": "body".*"DM Serif Display", "DM Sans"/) })]);
    });

    it("noRawColors: a literal paint, with the theme colour it matches within the tolerance as the fix", () => {
        const { issues } = checkThemeRules({
            theme: withRules({ kind: "noRawColors", tolerance: 0.02 }),
            nodes: [{
                ref: "n",
                paints: [
                    { at: "n.props.fill", value: "#E96868" },
                    { at: "n.props.stroke.fill", value: "#00ff00" },
                    { at: "n.props.shadow", value: "rgb(233 103 103 / 0.5)" },
                    { at: "x1", value: "accent/50" },
                    { at: "x2", value: "transparent" },
                    { at: "x3", value: "var(--accent, #ffffff)" },
                    { at: "x4", value: "var(--surface, #123456)" },
                ],
            }],
        });
        expect(issues.map((i) => [i.path, i.fix])).toEqual([
            ["n.props.fill", 'Use "coral-500", the theme colour it matches.'],
            ["n.props.stroke.fill", expect.stringMatching(/^Name a theme colour \("coral-500", .*"primary"\); the nearest, ".+", is \d\.\d\d away\.$/)],
            ["n.props.shadow", 'Use "coral-500/50", the theme colour it matches.'],
            ["x4", expect.stringMatching(/^Name a theme colour/)],
        ]);
    });

    it("contrast: a text in the listed styles against the ground under it, naming a colour that reaches it", () => {
        const nodes: ThemeRuleNode[] = [
            { ref: "card", fill: "muted" },
            { ref: "on-card", text: "Quarterly", variant: "body" },
            { ref: "on-paper", text: "Quarterly" },
            { ref: "title", text: "Big", variant: "title" },
        ];
        const result = checkThemeRules({
            theme: withRules({ kind: "contrast", text: ["body", "label"], min: 4.5 }),
            nodes,
            frames: [frame([
                { ref: "card", bounds: box(100, 100, 800, 400), opacity: 1 },
                { ref: "on-card", bounds: box(150, 150, 300, 60), opacity: 1 },
                { ref: "on-paper", bounds: box(1000, 600, 300, 60), opacity: 1 },
                { ref: "title", bounds: box(150, 300, 300, 60), opacity: 1 },
            ])],
        });
        expect(result.issues.map((i) => i.path)).toEqual(["on-card"]);
        expect(result.issues[0].message).toMatch(/^At 1\.00s \(frame 30\), on-card \(body\) reaches \d\.\d\d:1 against its ground; the theme asks for 4\.5:1\.$/);
        expect(result.issues[0].fix).toMatch(/^Set it in "paper" \(\d+\.\d:1 on this ground\)/);
    });

    it("contrast: a text fading in is read once it is in, and one held faint is reported", () => {
        const fading = (opacities: number[]) => checkThemeRules({
            theme: withRules({ kind: "contrast", text: ["body"], min: 4.5 }),
            nodes: [{ ref: "t", text: "Hello", variant: "body" }],
            frames: opacities.map((opacity, frame) => ({ frame, width: 100, height: 100, nodes: [{ ref: "t", bounds: { x: 10, y: 10, width: 30, height: 10 }, opacity }] })),
        }).issues;
        expect(fading([0.1, 0.4, 1])).toEqual([]);
        expect(fading([0.1, 0.2, 0.2])).toHaveLength(1);
    });

    it("contrast: the ground is the scene's when nothing is under the text, and the text's own fill wins over its style", () => {
        const { issues } = checkThemeRules({
            theme: withRules({ kind: "contrast", text: ["label"], min: 3 }),
            nodes: [{ ref: "t", text: "axis", variant: "label", fill: "#f0f0f0" }],
            frames: [frame([{ ref: "t", bounds: box(10, 10, 100, 20), opacity: 1 }], { background: "#ffffff" })],
        });
        expect(issues).toHaveLength(1);
        expect(contrastRatio([1, 1, 1, 1], [0, 0, 0, 1])).toBeCloseTo(21);
    });

    it("contrast: a shape that takes its fill from a named style is the ground its text stands on", () => {
        const theme: Theme = { ...withRules({ kind: "contrast", text: ["body"], min: 4.5 }), styles: [{ id: "plate", name: "Plate", props: { fill: "ink" } }, { id: "bar", name: "Bar", props: { fill: { type: "linear-gradient", colors: ["ink", "paper"], start: { x: -1, y: 0 }, end: { x: 1, y: 0 } } } }] };
        const on = (variant?: string, x = 100) => checkThemeRules({
            theme,
            nodes: [{ ref: "plate", type: "rect", styled: true, ...(variant && { variant }) }, { ref: "t", text: "Hello", variant: "body", fill: "paper" }],
            frames: [frame([{ ref: "plate", bounds: box(0, 0, 800, 400), opacity: 1 }, { ref: "t", bounds: box(x, 100, 200, 60), opacity: 1 }], { background: "#ffffff" })],
        }).issues;
        expect(on("plate")).toEqual([]);
        // A gradient is read where the text stands: its dark end holds light text, its light end does not.
        expect(on("bar", 0)).toEqual([]);
        expect(on("bar", 600)).toHaveLength(1);
        expect(on()).toHaveLength(1);
    });

    it("safeArea: text and accent-painted nodes that cross the inset, not full-bleed grounds or other shapes", () => {
        const { issues } = checkThemeRules({
            theme: withRules({ kind: "safeArea", inset: 0.05 }),
            nodes: [
                { ref: "edge-text", text: "Hello" },
                { ref: "safe-text", text: "Hello" },
                { ref: "dot", fill: "accent" },
                { ref: "ink-rect", fill: "ink" },
                { ref: "accent-ground", fill: "accent" },
            ],
            frames: [frame([
                { ref: "accent-ground", bounds: box(0, 0, 1920, 1080), opacity: 1 },
                { ref: "edge-text", bounds: box(0, 400, 600, 100), glyphs: box(60, 420, 300, 60), opacity: 1 },
                { ref: "safe-text", bounds: box(0, 600, 600, 100), glyphs: box(200, 620, 300, 60), opacity: 1 },
                { ref: "dot", bounds: box(1850, 500, 40, 40), opacity: 1 },
                { ref: "ink-rect", bounds: box(0, 0, 40, 40), opacity: 1 },
            ])],
        });
        expect(issues.map((i) => i.path)).toEqual(["edge-text", "dot"]);
        expect(issues[1].message).toMatch(/the accent, "accent"/);
        expect(issues[0].fix).toBe("Keep it at least 96 px from the left and right and 54 px from the top and bottom.");
    });

    it("textLength: a text in the style with more words than allowed; no variant reads as roles.text", () => {
        const { issues } = checkThemeRules({
            theme: withRules({ kind: "textLength", style: "title", maxWords: 5 }, { kind: "textLength", style: "body", maxWords: 2 }),
            nodes: [
                { ref: "a", text: "One two three four five", variant: "title" },
                { ref: "b", text: "One two three four five six", variant: "title" },
                { ref: "c", text: "  three  little words " },
            ],
        });
        expect(issues.map((i) => [i.ruleIndex, i.path])).toEqual([[0, "b.props.text"], [1, "c.props.text"]]);
        expect(issues[0].message).toBe('B has 6 words; a "title" text has at most 5.');
    });

    it("skips an unknown kind and a frame rule without frames, each with a note", () => {
        const { issues, notes } = checkThemeRules({
            theme: withRules({ kind: "sparkle" } as unknown as ThemeRule, { kind: "safeArea", inset: 0.05 }),
            nodes: [{ ref: "a", text: "x" }],
        });
        expect(issues).toEqual([]);
        expect(notes).toEqual([
            'rules[0]: "sparkle" is not a rule kind this format knows; it was skipped.',
            "rules[1]: safeArea reads sampled frames, and none were given; it was not checked.",
        ]);
    });

    it("reads the rules of the theme it extends", () => {
        const base: Theme = { ...MOTIONSCRIPT, id: "base", rules: [{ kind: "textLength", style: "title", maxWords: 1 }] };
        const child: Theme = { format: 1, id: "child", name: "Child", extends: "base", colors: [], text: [] };
        expect(checkThemeRules({ theme: child, base, nodes: [{ ref: "a", text: "Two words", variant: "title" }] }).issues).toHaveLength(1);
    });
});

describe("paintsOf", () => {
    it("collects paints under paint-like keys, gradient stops included, and nothing else", () => {
        expect(paintsOf({
            fill: "accent",
            stroke: { fill: "#fff", weight: 2, cap: "round" },
            gridFill: "rule/50",
            labelColor: "var(--muted, #888)",
            text: "red",
            fontFamily: "DM Sans",
            gradient: { fill: { kind: "linear", stops: [{ color: "#000", at: 0 }, { color: "ink", at: 1 }] } },
        })).toEqual([
            { at: "props.fill", value: "accent" },
            { at: "props.stroke.fill", value: "#fff" },
            { at: "props.gridFill", value: "rule/50" },
            { at: "props.labelColor", value: "var(--muted, #888)" },
            { at: "props.gradient.fill.stops[0].color", value: "#000" },
            { at: "props.gradient.fill.stops[1].color", value: "ink" },
        ]);
    });
});
