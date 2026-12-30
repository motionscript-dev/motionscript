import { afterAll, describe, expect, it } from "vitest";
import { Effects, Graphics2D } from "@motionscript/core";
import { adapter, lab, most, SIZE } from "./lab.js";

/** Flat drawing whose short ways must come out as the long ones. */

const one = adapter ? lab() : null!;
const page = (color: string) => new Graphics2D().rect({ width: SIZE, height: SIZE }).fill(color);
const at = (px: Uint8Array, x: number, y: number) => [...px.slice((y * SIZE + x) * 4, (y * SIZE + x) * 4 + 4)];

describe.runIf(adapter)("flat drawing", () => {
    afterAll(() => one.free());

    it("blends a shape over an opaque page as the mode says, at any alpha", async () => {
        const [page0, ink] = [[200, 120, 40], [100, 180, 220]];
        const modes = { multiply: (s: number, d: number) => s * d, screen: (s: number, d: number) => s + d - s * d };
        for (const [blend, mix] of Object.entries(modes)) {
            for (const alpha of [1, 0.4]) {
                const px = await one.flat(page(`rgb(${page0.join()})`).rect({ width: 40, height: 40 }).fill({ type: "solid", color: `rgba(${ink.join()},${alpha})`, blend } as never));
                const want = page0.map((d, i) => 255 * (alpha * mix(ink[i]! / 255, d / 255) + (1 - alpha) * (d / 255)));
                at(px, 48, 48).slice(0, 3).forEach((v, i) => expect(Math.abs(v - want[i]!), `${blend} at ${alpha}`).toBeLessThanOrEqual(1.5));
                expect(at(px, 5, 5)).toEqual([...page0, 255]);
            }
        }
    });

    it("multiplies over nothing as the ink alone", async () => {
        // Under a mask, what it draws on starts clear.
        const masked = (fill: unknown) => new Graphics2D().mask().rect({ width: SIZE, height: SIZE }).fill("#ffffff").applyMask().rect({ width: 40, height: 40 }).fill(fill as never).endMask();
        const px = await one.flat(masked({ type: "solid", color: "#64b4dc", blend: "multiply" }));
        expect(at(px, 48, 48)).toEqual([0x64, 0xb4, 0xdc, 255]);
        expect(most(px, await one.flat(masked("#64b4dc")))).toBeLessThanOrEqual(1);
    });

    it("blurs many shapes in one frame as each alone", async () => {
        const dots = [[-28, 28, 3], [28, 28, 6], [-28, -28, 9], [28, -28, 3]] as const;
        const blurred = (g: Graphics2D, [x, y, by]: (typeof dots)[number]) => g.ellipse({ x, y, width: 16, height: 16 }).fill("#ff8000").effects(Effects.blur(by));
        // Each in a drawing of its own, as an effect takes what its drawing holds.
        const all = await one.flat(...dots.map((d) => blurred(new Graphics2D(), d)));
        for (const d of dots) {
            const alone = await one.flat(blurred(new Graphics2D(), d));
            const [x0, y0] = [d[0] < 0 ? 0 : SIZE / 2, d[1] > 0 ? 0 : SIZE / 2];
            let worst = 0, seen = 0;
            for (let y = y0 + 8; y < y0 + 40; y++) for (let x = x0 + 8; x < x0 + 40; x++) at(alone, x, y).forEach((v, i) => {
                worst = Math.max(worst, Math.abs(v - at(all, x, y)[i]!));
                seen = Math.max(seen, v);
            });
            expect(seen).toBeGreaterThan(40);
            expect(worst, `blurred by ${d[2]}`).toBeLessThanOrEqual(2);
        }
    });

    it("fills shapes apart under one paint as each under its own", async () => {
        const bar = (g: Graphics2D, i: number) => g.rect({ x: i * 14 - 34.7, y: 0.4, width: 7, height: 60, cornerRadius: 2 });
        const together = page("#101010"), each = page("#101010");
        for (let i = 0; i < 6; i++) {
            bar(together, i);
            bar(each, i).fill("rgba(255,128,0,0.7)");
        }
        const px = await one.flat(together.fill("rgba(255,128,0,0.7)"));
        expect(at(px, 13, 48)).not.toEqual([16, 16, 16, 255]);
        expect(most(px, await one.flat(each))).toBe(0);
    });
});
