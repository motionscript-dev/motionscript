import { describe, expect, it } from "vitest";
import { Geo } from "@/render3d/builders";
import { Graphics3D } from "@/render3d/graphics3d";
import { looksOf3D } from "@/render3d/looks";
import { hash3D, isScatterOf3D, resolveScatter3D, scatterBounds3D, scatterLevels3D, turned3D, type ScatterOp3D, type ScatterOptions3D } from "@/render3d/scatter";
import { Scene3D } from "@/render3d/scene3d";
import { forEachTexture3D } from "@/render3d/walk";
import { Solid } from "@/render3d/solid/solid";
import { Scatter3D } from "@/components/builtins/three/three";

const said = (options: ScatterOptions3D, things: object[] = [{}]) => {
    const all: string[] = [];
    const plan = resolveScatter3D(options, things as never, (at) => all.push(at));
    return { plan, all };
};
const op = (g: Graphics3D) => g.ops()[0] as ScatterOp3D;

describe("what a scatter is asked for", () => {
    it("has a plain default for all of it, and a thing's own stance over the rest's", () => {
        const { plan } = said({ size: [0.5, 1.5], tilt: 10 }, [{ size: 2 }, {}]);
        expect(plan).toMatchObject({ count: 100, density: undefined, seed: 1, grow: 1, spacing: undefined, masks: [], things: [{ size: [2, 2], tilt: 10, turn: 360 }, { size: [0.5, 1.5], tilt: 10 }] });
        expect(said({ density: 4 }).plan).toMatchObject({ density: 4, count: undefined });
        expect(said({ along: [[0, 0, 0], [1, 0, 0]] }).plan).toMatchObject({ count: undefined, things: [{ turn: 0 }] });
        expect(said({ slope: 30 }).plan.slope).toEqual([0, 30]);
        expect(said({ wind: 0.4, clumps: 0.5 }).plan).toMatchObject({ wind: { strength: 0.4, direction: 0, speed: 3, gust: 8 }, clumps: { amount: 0.5, size: 1 } });
    });

    it("leaves out what makes no sense, and says where", () => {
        const { plan, all } = said({
            density: -1, tilt: "much", size: [2, 1], mask: [{ circle: [0, 0], radius: 0 }, { blob: 1 }, { noise: 2 }, { any: [{ box: [0, 0], size: 1 }, 3] }], wind: { gust: 0 },
        } as never);
        expect(all.sort()).toEqual(["density", "mask[0].radius", "mask[1]", "mask[3].any[1]", "size", "tilt", "wind.gust"]);
        expect(plan.masks).toEqual([{ noise: 2 }, { any: [{ box: [0, 0], size: 1 }] }]);
        expect(plan.count).toBe(100);
    });

    it("names what it doesn't know, and what does nothing", () => {
        const of = (options: object, things?: object[]) => said(options as never, things).all;
        expect(of({ amount: 3, random: 1, mask: { circle: [0, 0], radius: 1, softness: 2 }, clumps: { amt: 1 }, wind: { force: 1 } }).sort()).toEqual(["amount", "clumps.amt", "mask.softness", "random", "wind.force"]);
        expect(of({}, new Graphics3D().scatter({ things: { geometry: Solid.box(), fill: "red", spread: 2 } as never }).ops().flatMap((o) => (o as ScatterOp3D).things))).toEqual(["things.spread"]);
        expect(of({ count: 3, density: 4 })).toEqual(["count"]);
        expect(of({ along: [[0, 0, 0], [1, 0, 0]], density: 4 })).toEqual(["density"]);
        expect(of({ along: [[0, 0, 0]] })).toEqual(["along"]);
        expect(of({ size: 1, density: 4, mask: [], colors: undefined })).toEqual([]);
        expect(said({ wind: 5 }).plan.wind.strength).toBe(1);
    });

    it("takes a mask that is no object for none", () => {
        for (const mask of ["noise", true, { any: ["x"] }, null]) {
            const g = new Graphics3D().scatter({ on: Solid.box(), things: { geometry: Solid.box() }, mask: mask as never });
            const pictures: string[] = [];
            forEachTexture3D(new Scene3D().draw(g), (t) => pictures.push(String(t)));
            expect(pictures).toEqual([]);
            expect(said({ mask: mask as never }).all.length).toBe(mask === null ? 0 : 1);
        }
    });

    it("may be near a node, or another scatter by the options it was given", () => {
        const stones = { on: Solid.box(), things: { geometry: Solid.box() }, count: 3 }, g = new Graphics3D().scatter(stones).scatter({ ...stones, mask: { near: stones, radius: 0, outside: true } });
        const ops = g.ops() as unknown as ScatterOp3D[];
        expect(ops.map((op) => isScatterOf3D(op, stones))).toEqual([true, false]);
        expect(said({ mask: { near: stones, radius: 0 } as never }).all).toEqual([]);
        expect(said({ mask: { near: "stones", radius: 1, soft: 1 } as never }).all).toEqual([]);
        for (const near of ["", 3, {}]) expect(said({ mask: { near, radius: 1 } as never }).all.length).toBe(1);
        expect(said({ mask: { near: "stones" } as never }).all.length).toBe(1);
    });

    it("is as large as what its masks, heights and line leave of the surface", () => {
        const size = (options: ScatterOptions3D) => { const b = scatterBounds3D(op(new Graphics3D().scatter({ on: Solid.box({ width: 100, height: 2, depth: 100 }), things: { geometry: Solid.sphere({ radius: 0.1 }) }, ...options })))!; return [b.max.x - b.min.x, b.min.y]; };
        expect(size({ mask: { circle: [3, 0], radius: 1 } })[0]).toBeLessThan(2.6);
        expect(size({ mask: { any: [{ circle: [3, 0], radius: 1 }, { box: [0, 0], size: 2 }] } })[0]).toBeLessThan(5.6);
        expect(size({ mask: { circle: [3, 0], radius: 1, outside: true } })[0]).toBeGreaterThan(100);
        expect(size({ height: [0.5, 2] })[1]).toBeGreaterThan(0);
        // Trees stand on it and reach no lower.
        expect(size({ upright: 1 })[1]).toBeCloseTo(-1);
        expect(size({ along: [[0, 1, 0], [1, 1, 0]] })[0]).toBeLessThan(1.6);
    });

    it("is recorded with its things' materials, and knows its looks and its box", () => {
        const g = new Graphics3D().scatter({ on: Solid.box({ width: 4, height: 1, depth: 2 }), position: [0, 3, 0], density: 5, size: [1, 2], things: [{ geometry: Solid.sphere({ radius: 0.1 }), fill: "red" }, { src: "tree.glb" }] });
        const scatter = op(g);
        expect(scatter).toMatchObject({ kind: "scatter", options: { density: 5, size: [1, 2] }, transform: { position: [0, 3, 0] } });
        expect(scatter.things[0].material).toMatchObject({ type: "lit", fill: "red" });
        expect(looksOf3D(g).map((l) => l.kind)).toEqual(expect.arrayContaining(["copies", "model"]));
        const box = scatterBounds3D(scatter)!, reach = 2 * Math.sqrt(0.1 ** 2 * 2 + 0.2 ** 2);
        expect(box.max.x).toBeCloseTo(2 + reach);
        expect(box.min.y).toBeCloseTo(2.5 - reach);
    });

    it("is a node, whose props are the same words", () => {
        const node = new Scatter3D({ on: Solid.plane(), things: { geometry: Geo.grass() }, density: 9, clumps: 0.4, grow: 0.5 } as never);
        expect((node as unknown as { _recordSelf(): Graphics3D })._recordSelf().ops()).toMatchObject([{ kind: "scatter", options: { density: 9, clumps: 0.4, grow: 0.5, seed: 1 } }]);
    });
});

describe("what copies are drawn with", () => {
    it("has simpler ones of a round solid and of grass, and none of a box", () => {
        const levels = scatterLevels3D(Solid.sphere({ radius: 1 }));
        expect(levels.map((l) => l.error)).toEqual([0.01, 0.04, 0.14, 0.4]);
        expect(scatterLevels3D(Solid.box())).toEqual([]);
        const grass = Geo.grass({ blades: 5, segments: 3 }), simpler = scatterLevels3D(grass);
        expect(simpler.map((l) => (l.geometry as typeof grass).index!.length / 3)).toEqual([30, 10]);
        expect(scatterLevels3D(Geo.buffer({ position: [0, 0, 0, 1, 0, 0, 0, 1, 0] }))).toEqual([]);
        expect(Geo.grass({ blades: 5, segments: 3 })).toBe(grass);
        expect(Math.min(...Array.from({ length: grass.position.length / 3 }, (_, i) => grass.position[i * 3 + 1]))).toBe(0);
    });

    it("comes from the same numbers everywhere", () => {
        expect([hash3D(0, 0, 0, 0), hash3D(1, 2, 3, 4), hash3D(-7, 2 ** 31, 5, 1)]).toMatchInlineSnapshot(`
          [
            3203289565,
            2350648120,
            1416232276,
          ]
        `);
        for (let i = -20; i < 40; i++) {
            const [c, s] = turned3D(i / 17);
            expect(c).toBeCloseTo(Math.cos((i / 17) * 2 * Math.PI), 9);
            expect(s).toBeCloseTo(Math.sin((i / 17) * 2 * Math.PI), 9);
        }
    });
});
