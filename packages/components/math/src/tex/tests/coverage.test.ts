import { describe, expect, it, vi } from "vitest";
import type { AssetScope, Node2D, PathCommand } from "@motionscript/sdk";

import { buildLatexPath, latexLoaderKey, LatexError, LatexFontsLoading, loadLatex, type LatexToken } from "../geometry";
import { play, scene, type Row } from "../../tests/harness";

/** The box a token's outline spans: [minX, minY, maxX, maxY], y down. */
function boxOf(path: readonly PathCommand[]): [number, number, number, number] {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const cmd of path) {
        if (!("x" in cmd && "y" in cmd)) continue;
        minX = Math.min(minX, cmd.x); maxX = Math.max(maxX, cmd.x);
        minY = Math.min(minY, cmd.y); maxY = Math.max(maxY, cmd.y);
    }
    return [minX, minY, maxX, maxY];
}

const synthetic = (kind: string) => (token: LatexToken) => token.token.startsWith(`__${kind}_`);

describe("text beyond ASCII", () => {
    /** One file per test, so neither font file has loaded before its first test asks for it. */
    it.each([
        { tex: String.raw`\text{Привет}`, letters: [..."Привет"] },
        { tex: String.raw`\text{héllo}`, letters: [..."héllo"] },
    ])("waits for $tex's font file, then draws every letter", async ({ tex, letters }) => {
        // Asked again before the file is in, it waits still: MathJax would leave the letter out, and that would be cached.
        expect(() => buildLatexPath(tex, 32)).toThrow(LatexFontsLoading);
        expect(() => buildLatexPath(tex, 32)).toThrow(LatexFontsLoading);
        await loadLatex(tex)();
        const { tokens } = buildLatexPath(tex, 32);
        expect(tokens.map((t) => t.token)).toEqual(letters);
        for (const token of tokens) expect(token.path.length).toBeGreaterThan(0);
    });

    it.each([String.raw`\textbf{é}`, String.raw`\textit{é}`, String.raw`\mathrm{ü}`, String.raw`\text{ñ ç ß ø}`])("typesets %s", async (tex) => {
        await loadLatex(tex)();
        const { tokens } = buildLatexPath(tex, 32);
        expect(tokens.length).toBeGreaterThan(0);
        for (const token of tokens) expect(token.path.length).toBeGreaterThan(0);
    });

    /** A glyph only an unbundled font file has fails the same way every time, not a retry that never ends. */
    it("names a glyph no bundled font has", async () => {
        await expect(loadLatex(String.raw`\checkmark`)()).resolves.toBeUndefined();
        for (let i = 0; i < 2; i++) {
            expect(() => buildLatexPath(String.raw`\checkmark`, 32)).toThrow(LatexError);
            expect(() => buildLatexPath(String.raw`\checkmark`, 32)).toThrow(/✓/);
        }
    });

    it("loads nothing more for a formula that needs nothing", async () => {
        await loadLatex("x^2")();
        expect(buildLatexPath("x^2", 32).tokens.length).toBe(2);
    });
});

/** mhchem's arrows are private-use characters of its font extension. */
const mhchemGlyph = (token: LatexToken) => /[\uE400-\uE42F]/u.test(token.token);

describe("mhchem", () => {
    it("draws the reaction arrow", async () => {
        const warn = vi.spyOn(console, "warn");
        const log = vi.spyOn(console, "log");
        const tex = String.raw`\ce{2H2 + O2 -> 2H2O}`;
        await loadLatex(tex)();
        const { tokens } = buildLatexPath(tex, 32);
        const arrow = tokens.find(mhchemGlyph);
        expect(arrow).toBeDefined();
        const [minX, minY, maxX, maxY] = boxOf(arrow!.path);
        expect(maxX - minX).toBeGreaterThan(2 * (maxY - minY));
        expect([...warn.mock.calls, ...log.mock.calls].flat().join(" ")).not.toMatch(/Invalid variant/);
        warn.mockRestore();
        log.mockRestore();
    });

    it.each([String.raw`\ce{A <=> B}`, String.raw`\ce{A <-> B}`, String.raw`\ce{A ->[\Delta] B}`])("draws an arrow in %s", (tex) => {
        const arrows = buildLatexPath(tex, 32).tokens.filter(mhchemGlyph);
        expect(arrows.length).toBeGreaterThan(0);
        for (const arrow of arrows) expect(arrow.path.length).toBeGreaterThan(0);
    });
});

describe("strokes", () => {
    it.each([
        { tex: String.raw`\cancel{x}`, rising: [true] },
        { tex: String.raw`\bcancel{x}`, rising: [false] },
        { tex: String.raw`\xcancel{x}`, rising: [true, false] },
    ])("strikes through $tex", ({ tex, rising }) => {
        const { tokens } = buildLatexPath(tex, 32);
        const x = boxOf(tokens.find((t) => t.token === "𝑥")!.path);
        const strikes = tokens.filter(synthetic("line"));
        expect(strikes.map((strike) => {
            const [minX, minY, maxX, maxY] = boxOf(strike.path);
            // It crosses the letter corner to corner.
            expect(minX).toBeLessThan(x[0]);
            expect(maxX).toBeGreaterThan(x[2]);
            expect(minY).toBeLessThan(x[1]);
            expect(maxY).toBeGreaterThan(x[3]);
            const start = strike.path[0] as { x: number; y: number };
            // y is down: a stroke rising to the right starts low on the left.
            return start.y > (minY + maxY) / 2 === start.x < (minX + maxX) / 2;
        })).toEqual(rising);
    });

    it("draws a box's frame, not a filled box", () => {
        const { tokens } = buildLatexPath(String.raw`\boxed{x}`, 32);
        const frame = tokens.find(synthetic("rect"))!;
        expect(frame.path.filter((cmd) => cmd.type === "Z")).toHaveLength(2);
        const x = boxOf(tokens.find((t) => t.token === "𝑥")!.path);
        const [minX, minY, maxX, maxY] = boxOf(frame.path);
        expect(minX).toBeLessThan(x[0]);
        expect(maxY).toBeGreaterThan(x[3]);
        expect(maxX - minX).toBeGreaterThan(x[2] - x[0]);
        expect(maxY - minY).toBeGreaterThan(x[3] - x[1]);
    });

    it("tilts \\cancelto's arrow", () => {
        const { tokens } = buildLatexPath(String.raw`\cancelto{0}{x}`, 32);
        const [minX, minY, maxX, maxY] = boxOf(tokens.find(synthetic("path"))!.path);
        expect(maxY - minY).toBeGreaterThan(0.5 * (maxX - minX));
    });
});

/** What a node asks its host to load, by key. */
function loaders(node: Node2D): string[] {
    const asked: string[] = [];
    const scope = new Proxy({} as AssetScope, {
        get: (_, kind) => (key: unknown) => {
            if (kind === "loader") asked.push(String(key));
        },
    });
    node.declareAssets(scope);
    return asked;
}

describe("a formula's loader", () => {
    it("is declared for each formula a node typesets", () => {
        const rows: Row[] = [
            { id: "f", type: "latex", props: { latex: String.raw`\text{Привет}` } },
            { id: "m", type: "latexMatrix", props: { entries: [["é"]] } },
            { id: "a", type: "axes2d", props: { width: 400, height: 300, xLabel: String.raw`$\text{été}$`, yLabel: "y" } },
        ];
        const played = play(scene(rows));
        played.at(0);
        expect(loaders(played.node("f"))).toContain(latexLoaderKey(String.raw`\text{Привет}`));
        expect(loaders(played.node("m"))).toContain(latexLoaderKey(String.raw`\begin{bmatrix} é \end{bmatrix}`));
        expect(loaders(played.node("a"))).toEqual(["math:mathjax", latexLoaderKey(String.raw`\text{été}`)]);
    });

    it("is one function per formula", () => {
        expect(loadLatex("a + b")).toBe(loadLatex("a + b"));
    });
});
