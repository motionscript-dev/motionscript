import { describe, expect, it } from "vitest";
import { Graphics3D, Mat, type MaterialOptions3D, type Relief3D } from "@motionscript/core";
import { adapter, lab, most, picture, SIZE } from "./lab.js";

/** Relief that each pixel finds for itself, beside the same one with vertices moved. */

const wave = (v: number) => 0.5 + 0.5 * Math.sin((v / 32) * Math.PI * 2);
const bumps = picture(64, (x, y) => { const v = Math.round(255 * wave(x) * wave(y)); return [v, v, v]; });
const checks = picture(64, (x, y) => ((x >> 3) + (y >> 3)) % 2 ? [230, 120, 40] : [30, 60, 160]);
const mean = (a: Uint8Array, b: Uint8Array) => a.reduce((sum, v, i) => sum + Math.abs(v - b[i]!), 0) / a.length;

describe.skipIf(!adapter)("relief by pixels", () => {
    const board = (one: ReturnType<typeof lab>, relief: Relief3D, { sun = { elevation: 60 }, shadow = false, more = {} }: { sun?: { elevation: number; orbit?: number }; shadow?: boolean; more?: MaterialOptions3D } = {}) => {
        const material = Mat.lit({ fill: "#ffffff", roughness: 1, maps: { color: checks, height: bumps }, relief, ...more });
        const g = new Graphics3D().plane({ width: 2, height: 2, segments: relief.by === "pixels" ? 1 : 400, rotation: [-50, 0, 0], material });
        return one.draw(one.front(g).light({ type: "ambient", intensity: 0.3 }).light({ type: "sun", intensity: 1, ...sun, shadow }).shadows());
    };

    it("puts what is painted on a surface where moved vertices put it", { timeout: 60_000 }, async () => {
        const one = lab();
        const [moved, seen, flat] = [await board(one, { height: 0.12, level: 1 }), await board(one, { height: 0.12, level: 1, by: "pixels" }), await board(one, { height: 0 })];
        expect(mean(moved, flat)).toBeGreaterThan(6);
        expect(mean(seen, moved)).toBeLessThan(mean(moved, flat) / 3);
        expect(one.issues()).toEqual([]);
        one.free();
    });

    it("leaves a surface alone where its heights are all at the level", { timeout: 60_000 }, async () => {
        const one = lab();
        const even = { maps: { color: checks, height: picture(4, () => [255, 255, 255]) } };
        const [seen, flat] = [await board(one, { height: 0.2, level: 1, by: "pixels" }, { more: even }), await board(one, { height: 0 }, { more: even })];
        // The picture's level of detail is told, not found by the GPU, which rounds it another way.
        expect(most(seen, flat)).toBeLessThanOrEqual(2);
        expect(mean(seen, flat)).toBeLessThan(0.1);
        one.free();
    });

    it("shades itself where the light has shadows, with nothing else there", { timeout: 60_000 }, async () => {
        const one = lab();
        const light = (px: Uint8Array) => px.reduce((sum, v) => sum + v, 0) / (SIZE * SIZE);
        // From the side, along the board.
        const low = (shadow: boolean) => board(one, { height: 0.25, by: "pixels" }, { sun: { orbit: 0, elevation: 20 }, shadow });
        expect(light(await low(true))).toBeLessThan(light(await low(false)) - 3);
        one.free();
    });
});
