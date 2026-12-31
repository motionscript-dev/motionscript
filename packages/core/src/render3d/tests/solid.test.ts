import { describe, expect, it } from "vitest";

import { Mask } from "../masks";
import { plainNames, Solid } from "../solid/solid";
import { SHAPES } from "../solid/shapes";
import type { SolidRecipe } from "../solid/steps";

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

const line: [number, number, number][] = [[0, 0, 0], [0, 1, 0], [1, 1, 0]];
const MAKERS = Solid as unknown as Record<string, (o: object) => Solid>;
const NEEDS: Record<string, object> = {
    lathe: { points: [[1, 0], [0.5, 1]] }, tube: { points: line }, extrude: { path: { rect: [2, 1] } }, sweep: { path: { circle: 1 }, points: line },
    loft: { sections: [{ path: { circle: 1 } }, { path: { circle: 1 }, position: [0, 0, 1] }] },
};

describe("Solid.from", () => {
    it.each(Object.keys(SHAPES))("fills in what a stored %s leaves out as its maker does", (op) => {
        const made = Solid.from({ v: 1, root: "a", nodes: { a: { op, ...NEEDS[op] } } } as never);
        expect(made.flattened().recipe.nodes.a).toEqual(MAKERS[op](NEEDS[op] ?? {}).recipe.nodes[op]);
        expect(made.bounds).toEqual(MAKERS[op](NEEDS[op] ?? {}).bounds);
        for (const key of Object.keys(SHAPES[op].unset)) {
            const { [key]: _, ...rest } = MAKERS[op](NEEDS[op] ?? {}).recipe.nodes[op];
            expect(Solid.from({ v: 1, root: "a", nodes: { a: rest } } as never).plain()?.shape).toEqual(MAKERS[op](NEEDS[op] ?? {}).plain()?.shape);
        }
    });

    it("keeps a recipe it can't read as it is, and throws for none", () => {
        const box = { op: "box" };
        for (const bad of [
            { v: 9, root: "a", nodes: { a: box } }, { v: 1, root: "b", nodes: { a: box } }, { v: 1, root: "a" }, { v: 1, root: "a", nodes: { a: 5 } }, {}, null,
            { v: 1, root: "a", nodes: { a: { op: "copy", of: "b" }, b: { op: "copy", of: "a" } } }, { v: 1, root: "a", nodes: { a: { op: "copy", of: "none" } } },
            { v: 1, root: "a", nodes: { a: box }, rooot: "a" }, { v: 1, root: "toString", nodes: { a: box } },
        ]) {
            const solid = Solid.from(bad as never);
            expect(solid.key).toBe(JSON.stringify(bad ?? {}));
            expect([solid.plain(), solid.bounds, solid.partNames, solid.texts, solid.boundsOf("side")]).toEqual([null, null, [], [], null]);
        }
    });
});

describe("a tube with a radius at each end", () => {
    it("is the line of a tube with a circle that changes size", () => {
        const horn = Solid.tube({ points: line, radius: [0.2, 0.05], segments: [4, 12], part: "horn", position: [0, 1, 0] });
        expect(horn.recipe.nodes[horn.recipe.root]).toEqual({
            op: "sweep", smooth: true, points: line, path: { circle: 0.2, segments: 12 }, endScale: 0.25, segments: 4, crease: 40, part: "horn", position: [0, 1, 0],
        });
        // A document may say it too, and an ease may pass 0.
        expect(Solid.from({ v: 1, root: "tube", nodes: { tube: { op: "tube", points: line, radius: [0.2, -0.05] } } } as never).recipe.nodes.tube).toMatchObject({ op: "sweep", endScale: 0 });
        // From a point it starts at nearly one.
        expect(Solid.tube({ points: line, radius: [0, 0.1] }).recipe.nodes.tube).toMatchObject({ path: { circle: 0.0001 }, endScale: 1000 });
        // It is round like a tube, unless it is to have edges.
        expect(Solid.tube({ points: line, radius: [0.2, 0.1] }).recipe.nodes.tube).toMatchObject({ crease: 55 });
        expect(Solid.tube({ points: line, radius: [0.2, 0.1], crease: 5 }).recipe.nodes.tube).toMatchObject({ crease: 5 });
        expect(Solid.tube({ points: line, radius: [0.2, 0.1], segments: [8, 24] }).recipe.nodes.tube).not.toHaveProperty("crease");
    });
});

describe("a solid with a mistake in it", () => {
    const wrong: Record<string, () => Solid> = {
        "a field no box has": () => Solid.box({ widht: 3 } as never),
        "a word for a width": () => Solid.box({ width: "wide" } as never),
        "null for a width": () => Solid.box({ width: null } as never),
        "null for a radius": () => Solid.sphere({ radius: null } as never),
        "a list of one": () => Solid.sphere({ radius: [1] } as never),
        "a word for two": () => Solid.cylinder({ radius: "x" } as never),
        "a word for segments": () => Solid.sphere({ segments: "many" } as never),
        "a lathe of nothing": () => Solid.lathe({} as never),
        "a tube of nothing": () => Solid.tube({} as never),
        "a tube of three radii": () => Solid.tube({ points: line, radius: [1, 2, 3] as never }),
        "null points": () => Solid.tube({ points: null } as never),
        "a point that is none": () => Solid.tube({ points: [[0, 0, 0], "up"] } as never),
        "an extrusion of nothing": () => Solid.extrude({} as never),
        "a path of numbers": () => Solid.extrude({ path: 4 } as never),
        "a path on one line": () => Solid.extrude({ path: [[0, 0], [1, 1], [2, 2]] }),
        "a bevel with a slip": () => Solid.extrude({ path: { rect: [1, 1] }, bevel: { siz: 1 } } as never),
        "a word for a place": () => Solid.box({ position: "x" } as never),
        "a word to move by": () => Solid.box().move("x" as never),
        "null to scale by": () => Solid.box().scale(null as never),
        "a scale that is none": () => Solid.box().scale(NaN),
        "a flag that is none": () => Solid.sphere({ capped: "no" } as never),
        "a part without a name": () => Solid.box({ part: "" }),
        "a list for faces": () => Solid.box({ faces: ["top"] } as never),
        "a mirror that is none": () => Solid.box({ mirror: "w" } as never),
        "a loft of words": () => Solid.loft({ sections: ["a", null] } as never),
        "a shape by its op": () => Solid.step("box", { width: "wide" }),
        "something else in a union": () => Solid.union({ type: "box" } as never),
        "a cut by a word": () => Solid.box().subtract("hole" as never),
        "a row that is none": () => Solid.box().array({ count: "3", step: "x" } as never),
        "a line that is none": () => Solid.box().along({ count: 3 } as never),
        "a sculpture of nothing": () => Solid.sculpt({} as never),
        "a sculpture of words": () => Solid.sculpt({ edits: ["head", { op: "tube" }, { op: "sphere", radius: "x" }, 4] } as never),
        "a group of nothing": () => Solid.sculpt({ edits: [{ op: "group", part: "a" }, { op: "pull", by: "up", radius: 1 }], symmetry: "w" } as never),
        "a cutaway of no axis": () => Solid.box().cutaway({ axis: "w" as never }),
    };
    it.each(Object.keys(wrong))("is no plain shape, and throws nowhere: %s", (what) => {
        const s = wrong[what]();
        for (const solid of [s, s.move([1, 0, 0]), s.scale(2), s.bevel(0.1), Solid.box().subtract(s), Solid.group(s, s.mirror("x"))]) {
            expect(solid.plain()).toBeNull();
            expect(typeof solid.key).toBe("string");
            expect(() => [solid.bounds, solid.boundsOf("side"), solid.partNames, solid.texts, solid.faced(), solid.cutaway()]).not.toThrow();
        }
    });
});

describe("Solid.sculpt", () => {
    const ear = { op: "sphere", name: "ear", radius: 0.1, position: [0.3, 0.5, 0], part: "ear" } as const;
    const cat = Solid.sculpt({
        symmetry: "x", blend: 0.05, edits: [
            { op: "sphere", radius: [0.4, 0.5, 0.4] }, ear, false,
            { op: "sphere", radius: 0.05, position: { x: 0.1, y: 0.1, z: 0 }, onto: "front", part: "eye" },
            { op: "tube", points: [[0, 0, -0.3], { x: 0, y: 0, z: -1 }], radius: [0.1, -0.01] },
        ],
    });

    it("is one step whose edits are plain numbers, comes back from its data, and can be placed", () => {
        const step = cat.recipe.nodes.sculpt as unknown as { edits: Record<string, unknown>[] };
        expect(step.edits).toHaveLength(4);
        expect(step.edits[2].position).toEqual([0.1, 0.1, 0]);
        expect(step.edits[3]).toMatchObject({ points: [[0, 0, -0.3], [0, 0, -1]], radius: [0.1, 0] });
        expect(Solid.from(JSON.parse(JSON.stringify(cat.recipe)) as never).key).toBe(cat.key);
        expect(cat.move([0, 1, 0]).recipe.nodes).toEqual({ sculpt: { ...step, position: [0, 1, 0] } });
        expect(cat.plain()).toBeNull();
    });

    it("is as big as its forms on both sides, and says where a part is", () => {
        expect(cat.partNames).toEqual(["ear", "eye"]);
        const ears = cat.boundsOf("ear")!, eyes = cat.boundsOf("eye")!, all = cat.bounds!;
        expect(ears.min.x).toBeCloseTo(-ears.max.x);
        expect(ears.max).toMatchObject({ x: expect.closeTo(0.405), y: expect.closeTo(0.605) });
        // Laid on the front, it is no lower than the back of it and no farther out than the front.
        expect(eyes.max.z).toBeGreaterThan(0.4);
        expect(all.min.z).toBeLessThan(-1);
        expect(cat.boundsOf("tail")).toBeNull();
        expect(Solid.sculpt({ edits: [ear, { op: "box", width: 0.1, height: 1, depth: 1, position: [0.3, 0.5, 0], mode: "keep" }] }).bounds!.max.x).toBeCloseTo(0.35);
    });

    it("holds what an ease carries too far, but for what may well be below 0", () => {
        const { edits } = Solid.sculpt({ edits: [
            { op: "sphere", radius: -0.1 }, { op: "pinch", radius: 1, amount: 0.95, soft: 1.2 }, { op: "inflate", amount: -0.1 },
            { op: "groove", points: [[0, 0, 0], [1, 0, 0]], radius: 0.1, depth: -0.1 }, { op: "noise", size: 1, amount: 0.1, octaves: 2.5 },
        ] }).recipe.nodes.sculpt as unknown as { edits: object[] };
        expect(edits).toMatchObject([{ radius: 0 }, { amount: 0.9, soft: 1 }, { amount: -0.1 }, { depth: -0.1 }, { octaves: 2 }]);
    });

    it("starts from any solid, which keeps its parts, and says where with masks", () => {
        const block = Solid.union(Solid.box({ width: 2, part: "stone" }), Solid.cylinder({ radius: 0.2, height: 3, part: "bar" }));
        const worn = block.sculpt({ edits: [
            { op: "inflate", amount: 0.1, mask: Mask.edges({ width: 0.1, spread: 1.2, noise: { seed: 2.5 } }) },
            { op: "inflate", amount: -0.1, mask: [Mask.top({ noise: null }), Mask.noise()] },
            { op: "noise", size: 1, amount: 0, mask: null },
            { op: "paint", part: "chip", mask: Mask.creases() },
        ] });
        const step = worn.recipe.nodes[worn.recipe.root] as unknown as { of: string; edits: object[] };
        expect(worn.recipe.nodes[step.of].op).toBe("union");
        expect(step.edits).toEqual([
            { op: "inflate", amount: 0.1, mask: { type: "edges", width: 0.1, spread: 1, noise: { seed: 2 } } },
            { op: "inflate", amount: -0.1, mask: [{ type: "top", noise: null }, { type: "noise" }] },
            { op: "noise", size: 1, amount: 0 },
            { op: "paint", part: "chip", mask: { type: "creases" } },
        ]);
        expect([...worn.partNames].sort()).toEqual(["bar", "chip", "stone"]);
        expect(worn.bounds!.max).toMatchObject({ x: expect.closeTo(1.1), y: expect.closeTo(1.6) });
        expect(worn.boundsOf("bar")!.max).toMatchObject({ x: expect.closeTo(0.3), y: expect.closeTo(1.6) });
        expect(Solid.from(JSON.parse(JSON.stringify(worn.recipe)) as never).key).toBe(worn.key);
    });

    it("presses one stamp on in many places", () => {
        const stamp = { op: "stamp", part: "scale", onto: "front", width: 0.2, height: 0.2, depth: 0.1, picture: ["19"] } as const;
        const slab = Solid.box({ width: 4, height: 4, depth: 1 });
        const step = (s: Solid) => (s.recipe.nodes[s.recipe.root] as unknown as { edits: object[] }).edits[0];
        const scaled = slab.sculpt({ edits: [{ ...stamp, position: [1, 0, 0], places: [{ position: { x: 0.5, y: 0, z: 0 } }, { position: [-0.5, 1, 0], scale: 2, rotation: undefined }] }] });
        expect(step(scaled)).toEqual({ ...stamp, position: [1, 0, 0], places: [{ position: [0.5, 0, 0] }, { position: [-0.5, 1, 0], scale: [2, 2, 2] }] });
        expect(scaled.bounds!.max.z).toBeCloseTo(0.7);
        const { min, max } = scaled.boundsOf("scale")!;
        expect(min.x).toBeGreaterThan(-0.1);
        expect(max.x).toBeLessThan(2);
        expect(max.y).toBeGreaterThan(1.2);
        expect(step(slab.sculpt({ edits: [{ ...stamp, places: null }] }))).toEqual(stamp);
        expect(slab.sculpt({ edits: [{ ...stamp, places: [] }] }).bounds!.max.z).toBeCloseTo(0.5);
    });
});

describe("a value an ease carries too far", () => {
    const shape = (s: Solid) => s.plain()!.shape;
    it("stays at the nearest that can be made", () => {
        expect(shape(Solid.cylinder({ sweep: 380 }))).toMatchObject({ turn: [0, 360] });
        expect(shape(Solid.circle({ sweep: -20 }))).toMatchObject({ turn: [0, 0] });
        expect(shape(Solid.sphere({ latitudeSweep: 200, startLatitude: -5 }))).toMatchObject({ latitude: [0, 180] });
        expect(shape(Solid.torus({ radius: 1, thickness: 1.3 }))).toMatchObject({ thickness: 0.999 });
        expect(shape(Solid.ring({ radius: 0.2, innerRadius: 0.5 }))).toMatchObject({ radius: 0.5, inner: 0.2 });
        expect(shape(Solid.torusKnot({ windings: [2.4, 0.2] }))).toMatchObject({ windings: [2, 1] });
        expect(shape(Solid.lathe({ points: [[-0.01, 0], [1, 1]] }))).toMatchObject({ points: [[0, 0], [1, 1]] });
        expect(shape(Solid.tube({ points: [[0, 0, 0], [0, 0, 0], [0, 1, 0]] }))).toMatchObject({ points: [[0, 0, 0], [0, 1, 0]] });
        expect(shape(Solid.tube({ points: [...line, line[0]], closed: true }))).toMatchObject({ points: line });
        expect(Solid.tube({ points: [[1, 0, 0], [1, 0, 0]] }).bounds).toBeNull();
        expect(shape(Solid.extrude({ path: { circle: 1, segments: 2.5 }, depth: 0 }))).toMatchObject({ depth: 0, outline: [{ segments: 3 }] });
    });

    it("leaves how far copies go around as it is, as those may go twice", () => {
        expect(Solid.box().radial({ count: 3, sweep: 720 }).recipe.nodes.radial.sweep).toBe(720);
    });
});

describe("the faces of a plain shape", () => {
    const names = (s: Solid) => plainNames(s.plain()!);
    it("are those it has, and not all its kind can have", () => {
        expect(names(Solid.sphere())).toEqual(["side"]);
        expect(names(Solid.sphere({ startLatitude: 90 }))).toEqual(["side", "top"]);
        expect(names(Solid.cylinder())).toEqual(["side", "top", "bottom"]);
        expect(names(Solid.cylinder({ sweep: 90 }))).toEqual(["side", "top", "bottom", "start", "end"]);
        expect(names(Solid.cylinder({ capped: false }))).toEqual(["side"]);
        expect(names(Solid.cone())).toEqual(["side", "bottom"]);
        expect(names(Solid.torus())).toEqual(["side"]);
        expect(names(Solid.lathe({ points: [[1, 0], [0, 1]] }))).toEqual(["side", "bottom"]);
        expect(names(Solid.lathe({ points: [[0, 1], [1, 0]] }))).toEqual(["side", "bottom"]);
        const bottle = (points: [number, number][], capped = true) => names(Solid.lathe({ points, capped }));
        expect(bottle([[0, 0], [1, 0], [1, 2], [0, 2]])).toEqual(["side", "top", "bottom"]);
        expect(bottle([[0, 0], [1, 0], [1, 2], [0, 2]], false)).toEqual(["side", "top", "bottom"]);
        expect(bottle([[0, 0], [1, 0], [1, 1], [0, 2]])).toEqual(["side", "bottom"]);
        expect(plainNames(Solid.cylinder().plain()!, true)).toEqual(["side", "top", "bottom", "start", "end"]);
        expect(Solid.sphere().faced().recipe.nodes.sphere.faces).toEqual({ side: "side" });
    });

    it("may be named while a turn passes through whole", () => {
        const cut = (sweep: number) => (Solid.cylinder({ sweep, faces: { start: "flesh", top: "lid" } }).bevel(0.1).recipe as SolidRecipe).nodes.cylinder.faces;
        expect(cut(90)).toEqual({ start: "flesh", top: "lid" });
        expect(cut(360)).toEqual({ top: "lid" });
    });
});
