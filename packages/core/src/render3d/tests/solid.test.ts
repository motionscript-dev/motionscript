import { describe, expect, it } from "vitest";

import { Solid } from "../solid/solid";

const wall = Solid.box({ width: 8, height: 3, depth: 0.3, part: "brick" });
const hole = Solid.box({ depth: 1 });

describe("Solid", () => {
    it("leaves what a call was made on as it was", () => {
        const before = JSON.stringify(wall);
        const cut = wall.subtract(hole).bevel(0.02);
        expect(JSON.stringify(wall)).toBe(before);
        expect(cut).not.toBe(wall);
        expect(cut.recipe.nodes[cut.recipe.root]).toMatchObject({ op: "bevel", width: 0.02 });
    });

    it("is the same recipe however it was put together, and comes back from its data", () => {
        const a = wall.subtract(hole.move([1, 0, 0]), hole.move([-1, 0, 0]));
        const b = wall.subtract(hole.move([1, 0, 0])).subtract(hole.move([-1, 0, 0]));
        expect(b.key).toBe(a.key);
        expect(Solid.from(JSON.parse(JSON.stringify(a.recipe)) as never).key).toBe(a.key);
    });

    it("makes one step of a thing used many times", () => {
        const nodes = Object.values(Solid.group(hole, hole.move([2, 0, 0]).bevel(0.1), hole).recipe.nodes);
        expect(nodes.filter((n) => n.op === "box" && n.position === undefined)).toHaveLength(1);
    });

    it("takes lists with holes in them, and none at all", () => {
        expect(wall.subtract(false, null, [undefined, []])).toBe(wall);
        expect(Solid.union(false, wall)).toBe(wall);
        expect(Solid.group().bounds).toBeNull();
    });

    it("stays the shape it is while it is only placed and named", () => {
        expect(wall.move([1, 0, 0]).rotate([0, 90, 0]).scale(2).part("late").plain()).toMatchObject({ part: "brick", shape: { op: "box" } });
        expect(wall.bevel(0.01).plain()).toBeNull();
    });

    it("keeps a size below 0 at 0, so an ease that overshoots is no mistake", () => {
        expect(Solid.box({ width: -0.1 }).recipe.nodes).toMatchObject({ [Solid.box({ width: -0.1 }).recipe.root]: { width: 0 } });
    });

    it("cuts away nothing where the plane is past it, and gives the cut face its part", () => {
        expect(wall.cutaway({ at: 5 })).toBe(wall);
        const open = wall.cutaway({ axis: "y", at: 1 });
        expect(open.partNames).toEqual(["brick", "cut"]);
        expect(open.boundsOf("cut")!.min.y).toBeCloseTo(1);
    });
});

describe("Solid.boundsOf", () => {
    it("is a face of a plain shape, flat, by its own name or the one given to it", () => {
        expect(Solid.box({ width: 4, height: 2 }).boundsOf("top")).toEqual({ min: { x: -2, y: 1, z: -0.5 }, max: { x: 2, y: 1, z: 0.5 } });
        expect(Solid.box({ faces: { front: "glass" } }).move([0, 0, 3]).boundsOf("glass")).toMatchObject({ min: { z: 3.5 }, max: { z: 3.5 } });
        expect(wall.boundsOf("top")).toBeNull();
    });

    it("follows a name through what is done to it", () => {
        const knob = Solid.sphere({ radius: 0.2, position: [2, 0, 0], part: "knob" });
        expect(Solid.group(wall, knob).move([0, 1, 0]).mirror("x").boundsOf("knob")).toMatchObject({ min: { x: -2.2, y: 0.8 }, max: { x: 2.2, y: 1.2 } });
        // A cutter leaves its name only where it met something.
        expect(wall.subtract(hole.part("reveal")).boundsOf("reveal")).toMatchObject({ min: { z: -0.15 }, max: { z: 0.15 } });
    });
});
