import { describe, expect, it } from "vitest";
import { Graphics3D, Mat, Scene3D, Solid, type Transform3D } from "@motionscript/core";
import { adapter, lab, most } from "./lab.js";

/** Many equal objects are one draw for the GPU, and the picture can't tell. */

const N = 192;
const COLOURS = ["#d04030", "#30a050", "#4060d0"];
const places: Transform3D[] = Array.from({ length: 300 }, (_, i) => ({
    position: [(i % 20) * 0.6 - 5.7, 0.3 + Math.floor(i / 100) * 0.7, Math.floor((i % 100) / 20) * 0.9 - 2],
    rotation: [i * 7, i * 17, 0],
    scale: i % 5 === 0 ? [0.5, 1.2, 0.8] : 1,
}));
/** `apart`: each of a material no other has, though no eye could tell. */
const scene = (apart: boolean, shadows: boolean) => {
    const g = new Graphics3D().mesh(Solid.box({ width: 30, height: 0.2, depth: 30 }), { material: Mat.lit({ fill: "#909090", roughness: 1 }), position: [0, -0.1, 0] });
    places.forEach((place, i) => g.mesh(Solid.box({ width: 0.4, height: 0.4, depth: 0.4 }), { ...place, material: Mat.lit({ fill: COLOURS[i % 3]!, roughness: 0.8 - (apart ? i * 1e-6 : 0) }) }));
    const s = new Scene3D().perspective({ position: [0, 3, 8], target: [0, 0.6, 0], fov: 40 }).tone({ mapping: "none" }).ground(false)
        .light({ type: "sky", intensity: 0.4 }).light({ type: "sun", intensity: 0.7, orbit: 200, elevation: 30, shadow: shadows })
        .light({ type: "spot", intensity: 30, position: [3, 6, 4], target: [0, 0, 0], angle: 40, shadow: shadows });
    return (shadows ? s.shadows() : s).draw(g);
};

describe.skipIf(!adapter)("equal objects drawn one by one", { timeout: 120_000 }, () => {
    for (const shadows of [false, true]) {
        it(`are the same picture in one draw${shadows ? ", and cast the same shadows" : ""}`, async () => {
            const [together, apart] = [lab(N), lab(N)];
            const a = await together.draw(scene(false, shadows)), b = await apart.draw(scene(true, shadows));
            const calls = [together, apart].map((l) => l.stats().draws3d);
            expect(most(a, b)).toBeLessThanOrEqual(2);
            expect(calls[0]!).toBeLessThan(calls[1]! / 10);
            together.free();
            apart.free();
        });
    }
});
