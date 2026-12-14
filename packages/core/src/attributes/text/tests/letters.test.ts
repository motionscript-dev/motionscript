import { describe, expect, it } from "vitest";

import { letterOps } from "../letters";

const slices = (text: string) => letterOps.letters(text).map(({ start, end }) => text.slice(start, end));

describe("letterOps.letters", () => {
    it("counts a base with its marks, an emoji sequence and a flag as one letter each", () => {
        expect(slices("éa")).toEqual(["é", "a"]);
        expect(slices("\u{1F44B}\u{1F3FD}!")).toEqual(["\u{1F44B}\u{1F3FD}", "!"]);
        expect(slices("\u{1F469}‍\u{1F4BB}x")).toEqual(["\u{1F469}‍\u{1F4BB}", "x"]);
        expect(slices("\u{1F1EB}\u{1F1F7}")).toEqual(["\u{1F1EB}\u{1F1F7}"]);
    });

    it("keeps spaces and newlines as letters, so an index counts caret steps", () => {
        expect(slices("a b\nc")).toEqual(["a", " ", "b", "\n", "c"]);
        expect(slices("a\r\nb")).toEqual(["a", "\r\n", "b"]);
    });
});

describe("letterOps.groups", () => {
    it("skips whitespace, one group per letter", () => {
        expect(letterOps.groups("ab c", "letters").map((g) => [g.first, g.count])).toEqual([[0, 1], [1, 1], [3, 1]]);
    });

    it("joins the letters between whitespace into words", () => {
        const groups = letterOps.groups("  hi  there\nyou", "words");
        expect(groups.map((g) => [g.first, g.count])).toEqual([[2, 2], [6, 5], [12, 3]]);
        expect(groups.map((g) => [g.start, g.end])).toEqual([[2, 4], [6, 11], [12, 15]]);
    });
});

describe("the letters attribute", () => {
    it("states a pose in full, and rests a pose with nothing off rest", () => {
        expect(letterOps.resolve([{ y: -0.4 }, null, { scale: 1 }])).toEqual([
            { x: 0, y: -0.4, scale: 1, rotation: 0, opacity: 1, blur: 0 },
            null,
            null,
        ]);
        expect(letterOps.resolve([{ opacity: 3, blur: -1 }])).toEqual([null]);
        expect(letterOps.resolve("nope" as never)).toEqual([]);
    });

    it("tweens letter by letter, a shorter list padded with rest", () => {
        const from = letterOps.resolve([{ y: -1, opacity: 0 }, { blur: 0.2 }]);
        const mid = letterOps.lerp(from, [], 0.5);
        expect(mid).toEqual([
            { x: 0, y: -0.5, scale: 1, rotation: 0, opacity: 0.5, blur: 0 },
            { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1, blur: 0.1 },
        ]);
        expect(letterOps.lerp([null], [], 0.5)).toEqual([null]);
    });

    it("lists the letters off rest by their offsets in the string", () => {
        const poses = letterOps.resolve([null, { x: 0.5 }, null, { rotation: 10 }]);
        expect(letterOps.posed("éb c", poses)).toEqual([
            { start: 2, end: 3, x: 0.5, y: 0, scale: 1, rotation: 0, opacity: 1, blur: 0 },
            { start: 4, end: 5, x: 0, y: 0, scale: 1, rotation: 10, opacity: 1, blur: 0 },
        ]);
    });
});
