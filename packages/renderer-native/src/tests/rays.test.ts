import { Env, Graphics3D, Mat, Post, Scene3D, type Material3D } from "@motionscript/core";
import { afterAll, describe, expect, it } from "vitest";
import { adapter, grey, lab, linear, most, type Rgb } from "./lab.js";

/** Bounced light and reflections by rays: against scenes whose light is known, and the same however a frame was reached. */

const walls = (g: Graphics3D, of: (wall: string) => Material3D, open?: string) => {
    const wall = (name: string, size: Rgb, position: Rgb) => (name === open ? g : g.box({ width: size[0], height: size[1], depth: size[2], position, material: of(name) }));
    wall("floor", [4.4, 0.2, 4.4], [0, -2.1, 0]);
    wall("ceiling", [4.4, 0.2, 4.4], [0, 2.1, 0]);
    wall("left", [0.2, 4, 4], [-2.1, 0, 0]);
    wall("right", [0.2, 4, 4], [2.1, 0, 0]);
    wall("back", [4, 4, 0.2], [0, 0, -2.1]);
    return wall("front", [4, 4, 0.2], [0, 0, 2.1]);
};
const inside = (g: Graphics3D, sky = 0, x = 0) => new Scene3D().perspective({ position: [x, 0, 1.8], target: [x, 0, -2], fov: 70 }).tone({ mapping: null }).indirect({ rays: true }).environment(sky ? grey(sky) : null).draw(g);
const matt = (fill: string, more: object = {}) => Mat.lit({ fill, roughness: 1, ior: 1, ...more } as never);

const at = (px: Uint8Array, u: number, v: number, size = Math.sqrt(px.length / 4)): Rgb => {
    const i = (Math.floor(v * size) * size + Math.floor(u * size)) * 4;
    return [linear(px[i]!), linear(px[i + 1]!), linear(px[i + 2]!)];
};

describe.skipIf(!adapter)("bounced light by rays", () => {
    const one = adapter ? lab() : null!;
    afterAll(() => one?.free());

    it("a closed room that glows is as bright as all its bounces make it", async () => {
        // Half of what falls on a wall comes back: 0.1 of its own, and as much again of the rest.
        const px = await one.draw(inside(walls(new Graphics3D(), () => matt("#bcbcbc", { emission: "#ffffff", emissionStrength: 0.1 }))));
        expect(one.issues()).toEqual([]);
        for (const [u, v] of [[0.5, 0.5], [0.1, 0.5], [0.5, 0.9], [0.3, 0.3]] as const) expect(at(px, u, v)[1], `${u}, ${v}`).toBeCloseTo(0.2, 1.9);
    });

    it("no light comes through the walls of a dark room, and what is behind the camera colours it", async () => {
        const dark = await one.draw(inside(walls(new Graphics3D(), () => matt("#ffffff")), 0.8));
        expect(Math.max(...dark.filter((_, i) => i % 4 < 3))).toBeLessThan(6);
        const open = await one.draw(inside(walls(new Graphics3D(), () => matt("#ffffff"), "front"), 0.8));
        expect(at(open, 0.5, 0.5)[1]).toBeGreaterThan(0.2);
        const red = await one.draw(inside(walls(new Graphics3D(), (name) => (name === "front" ? matt("#000000", { emission: "#ff0000" }) : matt("#ffffff")))));
        const [r, g] = at(red, 0.5, 0.5);
        expect(r).toBeGreaterThan(0.2);
        expect(g).toBeLessThan(0.01);
    });

    it("is one picture however it was reached, and stays where it is as the camera passes", async () => {
        const room = (x: number) => inside(walls(new Graphics3D(), (name) => matt(name === "left" ? "#c04030" : "#d0d0d0"), "front").sphere({ radius: 0.5, position: [0.6, -1.5, -1], material: matt("#ffffff") }), 0.8, x);
        const first = await one.draw(room(0));
        const beside = await one.draw(room(0.01));
        await one.draw(room(0.3));
        expect(most(first, await one.draw(room(0)))).toBe(0);
        const off = first.map((v, i) => Math.abs(v - beside[i]!)).sort();
        expect(off[Math.floor(off.length * 0.95)]).toBeLessThanOrEqual(1);
    });

    it("a scene without them has no pass of theirs", async () => {
        await one.draw(new Scene3D().perspective({ position: [0, 0, 4], fov: 50 }).environment(Env.studio()).indirect(true).draw(new Graphics3D().sphere({ radius: 1 })));
        expect(one.passes().filter((p) => p.includes("spots"))).toEqual([]);
    });
});

describe.skipIf(!adapter)("reflections by rays", () => {
    const one = adapter ? lab() : null!;
    afterAll(() => one?.free());
    const glow = (color: string) => matt("#000000", { emission: color });
    /** A wall that mirrors, seen head on: left of the middle it shows a green ball's side of what is behind the camera, right of it a red one's. */
    const mirrored = (roughness = 0, rays = true, x = 0) => new Scene3D().perspective({ position: [x, 0, 0], target: [x, 0, -2], fov: 60 }).tone({ mapping: null }).indirect(false).environment(null)
        .post([Post.ssr({ rays })]).draw(new Graphics3D()
            .box({ width: 6, height: 6, depth: 0.1, position: [0, 0, -2.05], material: Mat.lit({ fill: "#ffffff", metalness: 1, roughness }) })
            .box({ width: 2, height: 4, depth: 0.1, position: [-1, 0, 1], material: glow("#00ff00") })
            .box({ width: 2, height: 4, depth: 0.1, position: [1, 0, 1], material: glow("#ff0000") }));

    it("a mirror shows what is behind the camera", async () => {
        const px = await one.draw(mirrored());
        expect(one.issues()).toEqual([]);
        const [left, right] = [at(px, 0.35, 0.5), at(px, 0.65, 0.5)];
        expect(left[1]).toBeGreaterThan(0.9);
        expect(left[0]).toBeLessThan(0.01);
        expect(right[0]).toBeGreaterThan(0.9);
        expect(right[1]).toBeLessThan(0.01);
        const march = await one.draw(mirrored(0, false));
        expect(Math.max(...at(march, 0.35, 0.5))).toBeLessThan(0.01);
    });

    it("a rougher one softens it, evenly", async () => {
        const width = (px: Uint8Array) => { let n = 0; for (let u = 0.2; u < 0.8; u += 0.005) { const [r, g] = at(px, u, 0.5); if (r > 0.05 && g > 0.05) n++; } return n; };
        const sharp = await one.draw(mirrored(0)), soft = await one.draw(mirrored(0.3));
        expect(width(sharp)).toBeLessThanOrEqual(2);
        expect(width(soft)).toBeGreaterThan(8);
        let last = 0;
        for (let u = 0.3; u < 0.7; u += 0.01) {
            const r = at(soft, u, 0.5)[0];
            expect(r).toBeGreaterThan(last - 0.02);
            last = r;
        }
    });

    it("is one picture however it was reached, and a scene that marches sends no rays", async () => {
        const first = await one.draw(mirrored(0.2));
        await one.draw(mirrored(0.2, true, 0.4));
        expect(most(first, await one.draw(mirrored(0.2)))).toBe(0);
        await one.draw(mirrored(0.2, false));
        expect(one.passes().filter((p) => /aim|facing|reflected/.test(p))).toEqual([]);
    });
});
