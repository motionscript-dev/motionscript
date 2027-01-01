import { Fog, Graphics3D, Mat, Scene3D } from "@motionscript/core";
import { NativeRenderer } from "../index.js";
import { afterAll, describe, expect, it } from "vitest";
import { adapter, lab, type Rgb } from "./lab.js";

/** Air written in WGSL, over all that is behind it. */

afterAll(() => NativeRenderer.releaseDevice());

const SIZE = 192;
const glowing = (steps: number) => Fog.volume("fn medium(in: VolumeIn) -> Medium { var m = new_medium(in); m.density = 0.004; m.albedo = vec3f(0.0); m.emission = vec3f(4.0, 1.5, 9.0); return m; }", { steps, reach: 20 });
const black = Mat.lit({ fill: "#000000", roughness: 1, ior: 1 });
const view = (g: Graphics3D) => new Scene3D().perspective({ position: [0, 0, 0], target: [0, 0, -1], fov: 40 }).indirect(false).environment(null).draw(g);
/** A wall farther off than the air goes, over the left half. */
const wall = (emission = "#000000") => new Graphics3D().box({ width: 40, height: 60, depth: 1, position: [-20, 0, -30.5], material: Mat.lit({ fill: "#000000", roughness: 1, ior: 1, emission }) });
const at = (px: Uint8Array, x: number, y: number) => [0, 1, 2, 3].map((c) => px[(y * SIZE + x) * 4 + c]!);

describe.skipIf(!adapter)("fog of type volume", () => {
    it.each([["nothing, by a tone curve", undefined, false], ["nothing", undefined, true], ["a plain page", "#304058", true]] as const)("lies over %s as over a wall that looks like it", async (_, page, plain) => {
        const one = lab(SIZE, page), scene = view(wall(page)).fog(glowing(16));
        if (plain) scene.tone({ mapping: null });
        // As a canvas says what its `fill` is.
        if (page) scene.under = { color: page, opacity: 1 };
        const px = await one.draw(scene), [covered, open] = [at(px, 60, 90), at(px, 130, 90)];
        expect(one.issues()).toEqual([]);
        one.free();
        expect(Math.max(...covered.slice(0, 3))).toBeGreaterThan(60);
        for (let c = 0; c < 3; c++) expect(Math.abs(covered[c]! - open[c]!)).toBeLessThanOrEqual(1);
    });
});
