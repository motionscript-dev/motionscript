import { Env, Graphics3D, Mat, Scene3D, type Material3D } from "@motionscript/core";
import { afterAll, describe, expect, it } from "vitest";
import { adapter, grey, lab, linear, most, type Rgb } from "./lab.js";

/** Bounced light by rays: against rooms whose light is known, and the same however a frame was reached. */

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

describe.skipIf(!adapter)("bounced light by rays", () => {
    const one = adapter ? lab() : null!;
    afterAll(() => one?.free());
    const at = (px: Uint8Array, u: number, v: number, size = Math.sqrt(px.length / 4)): Rgb => {
        const i = (Math.floor(v * size) * size + Math.floor(u * size)) * 4;
        return [linear(px[i]!), linear(px[i + 1]!), linear(px[i + 2]!)];
    };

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
