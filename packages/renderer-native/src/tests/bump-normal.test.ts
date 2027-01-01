import { describe, expect, it } from "vitest";
import { Graphics3D, Mat } from "@motionscript/core";
import { adapter, lab, linear, SIZE } from "./lab.js";

/** Bumps of a surface script from a height (`bump_normal`). */

describe.skipIf(!adapter)("bump_normal", () => {
    const WAVES = "let h = sin(in.local.x * 12.0) * 0.05;";
    const shown = (n: string) => `fn surface(in: SurfaceIn) -> Surface { var s = new_surface(in); ${WAVES} s.color = vec3f(0.0); s.emission = ${n} * 0.5 + 0.5; return s; }`;
    /** Each pixel's normal along the middle row, `drawn` times as large, moved by `x`. */
    const row = async (n: string, drawn = 1, x = 0) => {
        const one = lab(SIZE, undefined, drawn), px = await one.draw(one.front(new Graphics3D().plane({ width: 1.8, height: 1.8, position: [x, 0, 0], material: Mat.shader(shown(n)) }))), issues = one.issues(), size = SIZE * drawn;
        one.free();
        expect(issues).toEqual([]);
        return Array.from({ length: size }, (_, i) => [0, 1, 2].map((c) => linear(px[(size * (size / 2) + i) * 4 + c]!) * 2 - 1));
    };
    const off = (a: number[][], b: number[][]) => a.map((v, i) => Math.max(...v.map((w, c) => Math.abs(w - b[i]![c]!)))).slice(8, -8).sort((x, y) => x - y);

    it("is the slope's own, as steep in an export as in a preview", { timeout: 60_000 }, async () => {
        const exact = "normalize(vec3f(-cos(in.local.x * 12.0) * 0.6, 0.0, 1.0))";
        for (const drawn of [1, 3]) expect(off(await row("bump_normal(in, h)", drawn), await row(exact, drawn)).at(-1), `${drawn}`).toBeLessThan(0.14 / drawn);
    });

    it("moves with the thing and leaves one without bumps alone", { timeout: 60_000 }, async () => {
        const still = await row("bump_normal(in, h)"), moved = await row("bump_normal(in, h)", 1, 4 / SIZE);
        expect(off(still.slice(0, -2), moved.slice(2)).at(-1)).toBeLessThan(0.01);
        expect(off(await row("bump_normal(in, 0.3)"), await row("in.normal")).at(-1)).toBeLessThan(0.01);
    });
});
