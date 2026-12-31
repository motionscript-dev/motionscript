import { describe, expect, it, vi } from "vitest";
import type { Loader } from "@motionscript/sdk";
import { play, scene } from "../../tests/harness";
import { Formulas } from "../formulas";

describe("Formulas", () => {
    it("asks for the typesetter and each formula's fonts, before the layout", () => {
        const task = vi.fn();
        Formulas.load({ task } as unknown as Loader, ["x^2", "\\mathcal{L}"]);
        expect(task.mock.calls.map(([key]) => key)).toEqual(expect.arrayContaining(["math:mathjax"]));
        expect(new Set(task.mock.calls.map(([key]) => key)).size).toBe(3);
        for (const [, , options] of task.mock.calls) expect(options).toEqual({ before: "layout" });
        Formulas.load({ task: () => { throw new Error("nothing to ask for"); } } as unknown as Loader, []);
    });

    it("gives a formula's outlines, null for one that is wrong", () => {
        const typeset = Formulas.typeset("x^2", 20)!;
        expect(typeset.tokens.length).toBe(2);
        expect(Formulas.typeset("x^2", 40)!.width).toBeCloseTo(typeset.width * 2);
        expect(Formulas.typeset("\\frac{1", 20)).toBeNull();
    });

    it("knows a formula's terms by name", () => {
        const played = play(scene([{ id: "f", type: "latex", props: { latex: "a+b", fontSize: 40 } }, { id: "r", type: "rect", props: {} }]));
        played.at(0);
        expect([Formulas.is(played.node("f")), Formulas.is(played.node("r"))]).toEqual([true, false]);
        const [a, b] = ["a", "b"].map((part) => Formulas.partBounds(played.node("f"), part)!);
        expect(a.x).toBeLessThan(b.x);
        expect(Formulas.partBounds(played.node("f"), "z")).toBeNull();
    });
});
