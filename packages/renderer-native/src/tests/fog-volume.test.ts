import { Fog, Graphics3D, Mat, Post, Scene3D } from "@motionscript/core";
import { NativeRenderer } from "../index.js";
import { afterAll, describe, expect, it } from "vitest";
import { adapter, lab, type Rgb } from "./lab.js";

/** Air written in WGSL, over all that is behind it. */

afterAll(() => NativeRenderer.releaseDevice());

const SIZE = 192;
const glowing = (steps: number) => Fog.volume("fn medium(in: VolumeIn) -> Medium { var m = new_medium(in); m.density = 0.004; m.albedo = vec3f(0.0); m.emission = vec3f(4.0, 1.5, 9.0); return m; }", { steps, reach: 20 });
const lit = (steps: number) => Fog.volume("fn medium(in: VolumeIn) -> Medium { var m = new_medium(in); m.density = 0.02; m.albedo = vec3f(1.0); return m; }", { steps, reach: 20 });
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

    it("has no grain round a lamp at few steps", async () => {
        const one = lab(SIZE);
        const scene = (steps: number) => view(wall()).light({ type: "lamp", position: [0.4, 0.2, -6], intensity: 6, color: "#ffffff" } as never).fog(lit(steps)).tone({ mapping: null });
        const few = (await one.draw(scene(24))).slice(), many = await one.draw(scene(512));
        expect(one.issues()).toEqual([]);
        one.free();
        let grain = 0, off = 0, n = 0, brightest = 0;
        for (let y = 40; y < 150; y++) for (let x = 40; x < 150; x++) {
            const value = (px: Uint8Array, dx: number, dy: number) => at(px, x + dx, y + dy)[1]!;
            const rough = (px: Uint8Array) => Math.abs(4 * value(px, 0, 0) - value(px, 1, 0) - value(px, -1, 0) - value(px, 0, 1) - value(px, 0, -1)) / 4;
            grain += rough(few) - rough(many);
            off += Math.abs(value(few, 0, 0) - value(many, 0, 0));
            brightest = Math.max(brightest, value(many, 0, 0));
            n++;
        }
        expect(brightest).toBeGreaterThan(100);
        expect(grain / n).toBeLessThan(0.1);
        expect(off / n).toBeLessThan(0.5);
    });

    it("doesn't leak over the edge of what stands before it", async () => {
        const one = lab(SIZE), near: Rgb = [0, 0, -2];
        const px = await one.draw(view(wall().box({ width: 0.5, height: 0.5, depth: 0.1, position: near, material: black })).fog(glowing(16)).tone({ mapping: null }));
        one.free();
        const row = Array.from({ length: SIZE }, (_, x) => at(px, x, 96)[2]!), middle = row[96]!, away = row[30]!;
        expect(away).toBeGreaterThan(middle + 60);
        const inside = row.flatMap((v, x) => (Math.abs(v - middle) <= 2 ? [x] : []));
        // All but the pixel its edge goes through.
        const between = row.filter((v) => v > middle + 2 && v < away - 12);
        expect(inside.length).toBeGreaterThan(40);
        expect(between.length).toBeLessThanOrEqual(2);
    });

    it("is no brighter along an edge than on both its sides", async () => {
        const one = lab(SIZE);
        for (const behind of [new Graphics3D(), wall()]) {
            const board = behind.box({ width: 3, height: 1, depth: 0.1, position: [0, -0.6, -2], rotation: [0, 0, 4], material: Mat.lit({ fill: "#000000", roughness: 1, ior: 1, emission: "#b0b0b0" }) });
            const px = await one.draw(view(board).fog(glowing(16)).tone({ mapping: null }));
            expect(one.issues()).toEqual([]);
            let over = 0, edges = 0;
            for (let x = 4; x < SIZE - 4; x++) {
                const column = Array.from({ length: SIZE }, (_, y) => at(px, x, y)[2]!), y = column.findIndex((_, i) => i > 8 && at(px, x, i)[1]! > 120);
                if (y < 0) continue;
                edges++;
                over = Math.max(over, Math.max(...column.slice(y - 3, y + 4)) - Math.max(column[y - 4]!, column[y + 4]!));
            }
            expect(edges).toBeGreaterThan(150);
            expect(over).toBeLessThanOrEqual(4);
        }
        one.free();
    });

    it("shows in what rays meet as it looks from behind the mirror", async () => {
        const one = lab(SIZE);
        // The eye at 0 and the mirror 2 in front of it, or the eye where the mirror shows it. The air is behind both, with a lamp in it and a board half before that.
        const air = Fog.volume("fn medium(in: VolumeIn) -> Medium { var m = new_medium(in); m.density = 0.06 * step(0.5, in.world.z); m.albedo = vec3f(0.9); return m; }", { steps: 400, reach: 24 });
        const scene = (mirror: boolean, hazy: boolean) => {
            const g = new Graphics3D().box({ width: 2, height: 1.2, depth: 0.1, position: [-1.2, -0.5, 4], material: black });
            if (mirror) g.box({ width: 9, height: 9, depth: 0.1, position: [0, 0, -2.05], material: Mat.lit({ fill: "#ffffff", metalness: 1, roughness: 0 }) });
            const at = mirror ? { position: [0, 0, 0], target: [0, 0, -1] } as const : { position: [0, 0, -4], target: [0, 0, -3] } as const;
            return new Scene3D().perspective({ ...at, fov: 40 }).tone({ mapping: null }).indirect(false).environment(null).light({ type: "lamp", position: [0.5, 0.3, 5], intensity: 3 }).fog(hazy ? air : null).post([Post.ssr({ rays: true })]).draw(g);
        };
        const seen = (await one.draw(scene(true, true))).slice(), clear = (await one.draw(scene(true, false))).slice(), truth = await one.draw(scene(false, true));
        expect(one.issues()).toEqual([]);
        one.free();
        let most = 0, off = 0, n = 0, brightest = 0, edges = 0;
        for (let y = 8; y < SIZE - 8; y++) for (let x = 8; x < SIZE - 8; x++) {
            // The lamp itself glints in the mirror.
            if (at(clear, x, y)[1]! > 2) continue;
            // A mirror swaps left and right.
            const want = at(truth, SIZE - 1 - x, y)[1]!, got = at(seen, x, y)[1]!;
            // Along the board's edge a reflection's air is softer.
            const edge = [[2, 0], [-2, 0], [0, 2], [0, -2]].some(([dx, dy]) => Math.abs(at(truth, SIZE - 1 - x + dx!, y + dy!)[1]! - want) > 12);
            if (edge) edges++;
            else most = Math.max(most, Math.abs(want - got));
            brightest = Math.max(brightest, want);
            off += Math.abs(want - got);
            n++;
        }
        expect(n).toBeGreaterThan(SIZE * SIZE * 0.6);
        expect(brightest).toBeGreaterThan(100);
        expect(edges / n).toBeLessThan(0.05);
        expect(off / n).toBeLessThan(1);
        expect(most).toBeLessThan(8);
    });
});
