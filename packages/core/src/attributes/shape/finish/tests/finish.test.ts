import { describe, expect, it, vi } from "vitest";
import { withTheme } from "@/attributes/shape/fill/color/parser";
import { fillOps } from "@/attributes/shape/fill/registry";
import { Graphics2D } from "@/render/graphics2d";
import { finishFill } from "../finish-fill";
import { finishOps } from "../finish";

const SOURCE = "fn finish(f: Finish) -> vec4f { return vec4f(f.color, 1.0); }";
const theme = { colors: { ink: "#102030" }, finishes: { print: { source: SOURCE, ink: "ink", outline: 3 } } };

describe("finishes", () => {
    it("resolves a name, and a name with fields changed, against the theme in scope", () => {
        withTheme(theme, () => {
            const print = finishOps.resolve("print")!;
            expect(print.source).toBe(SOURCE);
            expect(print.ink[2]).toBeCloseTo(0x30 / 255);
            expect(finishOps.resolve({ name: "Print", size: 2 })).toMatchObject({ source: SOURCE, size: 2, outline: 3 });
        });
    });

    it("draws the plain colour for a name the theme lacks, and says so once", () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        withTheme(theme, () => {
            expect(finishOps.resolve("wash")).toBeNull();
            expect(finishOps.resolve("wash")).toBeNull();
        });
        expect(warn).toHaveBeenCalledTimes(1);
        warn.mockRestore();
        expect(finishOps.resolve("none")).toBeNull();
    });

    it("paints the flat layers of a fill and leaves the rest", () => {
        const finish = finishOps.resolve({ source: SOURCE })!;
        const fill = fillOps.resolve(["#ff0000", { type: "image", src: "a.png" }] as never);
        const painted = finishFill(fill, finish, new Graphics2D().rect({ width: 10, height: 10, cornerRadius: 4 }).ops());
        expect(painted.map((l) => l.type)).toEqual(["shader", fill[1].type]);
        expect((painted[0] as { uniforms: Record<string, unknown> }).uniforms).toMatchObject({ outline: 1, color: [1, 0, 0, 1] });
        // Kept through a re-resolve, which is how a drawn fill reaches the renderer.
        expect(fillOps.resolve(painted as never)[0]).toMatchObject({ fallback: [1, 0, 0, 1] });
        expect(finishFill(fill, null)).toBe(fill);
    });

    it("tweens its numbers and snaps its source", () => {
        const a = finishOps.resolve({ source: SOURCE, size: 1 })!;
        const b = finishOps.resolve({ source: SOURCE, size: 3 })!;
        expect(finishOps.lerp(a, b, 0.5)!.size).toBe(2);
        expect(finishOps.lerp(a, null, 0.4)).toBe(a);
        expect(finishOps.lerp(a, null, 0.6)).toBeNull();
    });
});
