import { Graphics3D, Mat, Post, Scene3D } from "@motionscript/core";
import { NativeRenderer } from "../index.js";
import { afterAll, describe, expect, it } from "vitest";
import { adapter, lab, linear } from "./lab.js";

/** What rays show in surfaces that aren't quite a mirror. */

afterAll(() => NativeRenderer.releaseDevice());

const SIZE = 320;
const TUBES = ["#ff2080", "#20d0ff", "#7030ff", "#ff8020"];

/** A dark metal box among glowing tubes, seen a little from above, so that its top is a few pixels high. */
const street = (roughness: number, ball = false) => {
    const material = Mat.lit({ fill: "#40404c", metalness: 0.9, roughness }), g = new Graphics3D();
    if (ball) g.sphere({ radius: 0.9, segments: [128, 64], position: [0, 1.5, 0], material });
    else g.box({ width: 1.6, height: 1.6, depth: 1.6, cornerRadius: 0.05, rotation: [0, 34, 0], position: [0, 0.8, 0], material });
    TUBES.forEach((fill, i) => {
        for (const z of [-4, 5]) g.box({ width: 0.09, height: 3, depth: 0.09, position: [i * 1.1 - 1.7, 2.1, z], material: Mat.lit({ fill: "#000000", roughness: 1, emission: fill, emissionStrength: 3 }) });
    });
    return new Scene3D().perspective({ position: [0, 2.45, 6], target: [0, 1.5, 0], fov: 24 }).tone({ mapping: null }).indirect({ rays: false }).post([Post.ssr({ rays: true })]).draw(g);
};
const light = (pixels: Uint8Array) => Float64Array.from({ length: SIZE * SIZE }, (_, i) => (linear(pixels[i * 4]!) + linear(pixels[i * 4 + 1]!) + linear(pixels[i * 4 + 2]!)) / 3);

describe.skipIf(!adapter)("rays in what is not quite a mirror", () => {
    it.each([[0.1, 0.015], [0.2, 0.08], [0.26, 0.08]])("are softened evenly on a face seen at a slant, %f rough", { timeout: 60_000 }, async (roughness, most) => {
        const one = lab(SIZE), seen = light(await one.draw(street(roughness)));
        let sum = 0, torn = 0;
        for (let y = 143; y < 155; y++) for (let x = 95; x < 165; x++) {
            const at = y * SIZE + x;
            sum += seen[at]!;
            torn += Math.abs(seen[at]! - (seen[at - SIZE]! + seen[at + SIZE]!) / 2);
        }
        expect(sum / (12 * 70)).toBeGreaterThan(0.01);
        expect(torn / sum).toBeLessThan(most);
        expect(one.issues()).toEqual([]);
        one.free();
    });

    it("leave no pixels bright by themselves where a mirror turns away", { timeout: 60_000 }, async () => {
        const one = lab(SIZE), seen = light(await one.draw(street(0.05, true)));
        let bright = 0, alone = 0;
        for (let y = 65; y < 160; y++) for (let x = 42; x < 104; x++) {
            const at = y * SIZE + x, own = seen[at]!;
            const around = [-SIZE - 1, -SIZE, -SIZE + 1, -1, 1, SIZE - 1, SIZE, SIZE + 1].reduce((sum, by) => sum + seen[at + by]!, 0) / 8;
            if (own < 0.05) continue;
            bright++;
            if (own > around * 3) alone++;
        }
        expect(bright).toBeGreaterThan(20);
        expect(alone / bright).toBeLessThan(0.3);
        one.free();
    });
});
