import type { LitMaterial3D } from "@/render3d/material";
import { resolveLitMaterial3D } from "@/render3d/material-lit";
import { describe, expect, it } from "vitest";

import { fillOps } from "@/attributes/shape/fill/registry";
import { Fills } from "@/attributes/shape/fill/chain";
import { strokeOps, type Stroke } from "@/attributes/shape/stroke/stroke";
import { Graphics3D, type Graphics3DOp } from "@/render3d/graphics3d";
import { isSurfaceTexture3D } from "@/render3d/texture";
import type { BufferGeometry3D } from "@/render3d/geometry";
import { Scene3D } from "@/render3d/scene3d";
import { component3d } from "@/components/factory/component3d";
import type { Node3D } from "@/components/trees/three/node3d";
import * as Paint3D from "@/components/modules/paint3d";

type Line = Extract<Graphics3DOp, { kind: "line" }>;

const EDGE: Paint3D.Segment3D[] = [[[0, 0, 0], [1, 0, 0]]];

function draw(stroke: Stroke, segments: readonly Paint3D.Segment3D[] = EDGE, options?: Paint3D.LinesOptions): Line[] {
    const g3 = Paint3D.lines(new Graphics3D(), strokeOps.resolve(stroke), segments, options);
    return g3.ops().filter((op): op is Line => op.kind === "line");
}

const points = (op: Line) => Array.from((op.geometry as BufferGeometry3D).position as Float32Array);

describe("Paint3D.material", () => {
    it("makes one solid layer a colour, its alpha the opacity", () => {
        const m = Paint3D.material(fillOps.resolve("rgba(255, 0, 0, 0.5)")) as LitMaterial3D;
        expect(m).toMatchObject({ type: "lit", lighting: { type: "unlit" } });
        expect(m.fill).toEqual([1, 0, 0, 1]);
        expect(m.opacity).toBeCloseTo(0.5);
    });

    it("multiplies a layer's own opacity in", () => {
        const m = Paint3D.material(fillOps.resolve({ type: "solid", color: "white", opacity: 0.25 })) as { opacity: number };
        expect(m.opacity).toBeCloseTo(0.25);
    });

    it("lights it when asked, laying extra fields over it", () => {
        const m = Paint3D.material(fillOps.resolve("white"), { lighting: { type: "realistic" }, roughness: 0.4, opacity: 0.5 }) as LitMaterial3D;
        expect(m).toMatchObject({ type: "lit", lighting: { type: "realistic" }, roughness: 0.4 });
        expect(m.opacity).toBeCloseTo(0.5);
    });

    it("makes a gradient a picture", () => {
        const m = Paint3D.material(fillOps.resolve(Fills.linearGradient(["red", "blue"]))) as LitMaterial3D;
        const { color, maps } = resolveLitMaterial3D(m);
        expect(color).toBeUndefined();
        expect(isSurfaceTexture3D(maps.color!)).toBe(true);
    });

    it("makes an empty fill invisible", () => {
        expect(Paint3D.material([])).toMatchObject({ lighting: { type: "unlit" }, visible: false });
    });
});

describe("Paint3D.lines", () => {
    it("draws one line in metres per layer, a weight in thousandths of a unit", () => {
        const ops = draw([{ weight: 8, fill: "white" }, { weight: 5.5, fill: "black" }], [EDGE[0]!, [[1, 0, 0], [1, 1, 0]]]);
        expect(ops.map((op) => [op.mode, op.shape.weightUnit])).toEqual([["segments", "m"], ["segments", "m"]]);
        expect(ops.map((op) => op.shape.weight)).toEqual([0.008, 0.0055]);
        expect(points(ops[0]!)).toEqual([0, 0, 0, 1, 0, 0, 1, 0, 0, 1, 1, 0]);
        expect(ops[1]!.geometry).toBe(ops[0]!.geometry);
    });

    it("carries the dashes in metres, with the caps and joins", () => {
        const [op] = draw({ weight: 2, fill: "black", dash: [100, 50], dashOffset: 25, cap: "round", join: "bevel", startCap: "square" });
        expect(op!.shape).toEqual({ weight: 0.002, weightUnit: "m", dash: [0.1, 0.05], dashOffset: 0.025, cap: "round", startCap: "square", endCap: "round", join: "bevel", miterLimit: 4 });
    });

    it("counts a weight in the unit the stroke has, and the dashes in metres", () => {
        const ops = draw([{ weight: 0.05, weightUnit: "m", fill: "white", dash: 0.2 }, { weight: 3, weightUnit: "px", fill: "black", dash: 0.2, dashOffset: 0.1 }]);
        expect(ops.map((op) => [op.shape.weight, op.shape.weightUnit, op.shape.dash, op.shape.dashOffset])).toEqual([[0.05, "m", [0.2, 0.2], 0], [3, "px", [0.2, 0.2], 0.1]]);
    });

    it("tweens between units", () => {
        const resolve = (stroke: Stroke) => strokeOps.resolve(stroke);
        const between = (from: Stroke, to: Stroke, t: number) => draw(strokeOps.lerp(resolve(from), resolve(to), t)).map((op) => [op.shape.weight, op.shape.weightUnit])[0];
        expect(between({ weight: 30, fill: "red" }, { weight: 0.05, weightUnit: "m", fill: "red" }, 0.5)).toEqual([expect.closeTo(0.04), "m"]);
        expect(between({ weight: 30, fill: "red" }, { weight: 4, weightUnit: "px", fill: "red" }, 0.25)).toEqual([0.03, "m"]);
        expect(between({ weight: 30, fill: "red" }, { weight: 4, weightUnit: "px", fill: "red" }, 0.75)).toEqual([4, "px"]);
        expect(strokeOps.resolve({ weight: 5 }, resolve({ weightUnit: "px" }))[0]).toMatchObject({ weight: 5, weightUnit: "px" });
        expect(resolve({ weight: 5 })[0]).not.toHaveProperty("weightUnit");
    });

    it("joins the segments that meet where nothing is dashed, or where it is told to", () => {
        expect(draw({ weight: 2, fill: "black" })[0]!.joined).toBe(true);
        expect(draw({ weight: 2, fill: "black", dash: 100 })[0]!.joined).toBeUndefined();
        expect(draw({ weight: 2, fill: "black", dash: 100 }, EDGE, { joined: true })[0]!.joined).toBe(true);
    });

    it("says which of a flat stroke's ideas a line has none of", () => {
        expect(draw({ weight: 2, fill: "black", endCap: "arrow" })[0]!.strays).toHaveProperty(["stroke.endCap"]);
        expect(draw({ weight: 2, fill: "black", align: "inside" })[0]!.strays).toBeUndefined();
    });

    it("fades every layer by opacity, and draws nothing at zero", () => {
        const [op] = draw({ weight: 2, fill: "rgba(0,0,0,0.5)" }, EDGE, { opacity: 0.5 });
        expect(op!.material).toMatchObject({ opacity: 0.25, transparent: true, depthWrite: false });
        expect(draw({ weight: 2, fill: "black" }, EDGE, { opacity: 0 })).toHaveLength(0);
    });

    it("cuts a length into a pattern's dashes, clipped to it and shifted by the offset", () => {
        expect(Paint3D.dashes(1, [0.3, 0.2])).toEqual([[0, 0.3], [0.5, 0.8]]);
        const shifted = Paint3D.dashes(1, [0.3, 0.2], 0.1).flat();
        [0, 0.2, 0.4, 0.7, 0.9, 1].forEach((at, i) => expect(shifted[i]).toBeCloseTo(at));
    });

    it("draws nothing for an empty stroke, a clear one, or no segments", () => {
        expect(draw([])).toEqual([]);
        expect(draw({ weight: 5, fill: "transparent" })).toEqual([]);
        expect(draw({ weight: 0, fill: "black" })).toEqual([]);
        expect(draw({ weight: 5, fill: "black" }, [])).toEqual([]);
    });

    it("colours with the first solid fill, opaque unless its alpha says otherwise", () => {
        const [solid] = draw({ weight: 5, fill: "red" });
        expect(solid!.material).toEqual({ type: "lit", lighting: { type: "unlit" }, fill: [1, 0, 0, 1], opacity: 1 });
        const [faint] = draw({ weight: 5, fill: "rgba(0, 0, 255, 0.4)" });
        expect(faint!.material).toMatchObject({ fill: [0, 0, 1, 1], transparent: true, depthWrite: false });
        expect((faint!.material as { opacity: number }).opacity).toBeCloseTo(0.4);
    });

    it("draws through solids when asked", () => {
        const [op] = draw({ weight: 5, fill: "black" }, EDGE, { through: true });
        expect(op!.material).toMatchObject({ depthTest: false, depthWrite: false, transparent: true });
    });

    it("lifts every segment by the offset given, and passes the transform on", () => {
        const [op] = draw({ weight: 5, fill: "black" }, EDGE, { lift: [0, 0.01, 0], transform: { position: [0, 3, 0] } });
        expect(points(op!)).toEqual([0, 0.01, 0, 1, 0.01, 0].map(Math.fround));
        expect(op!.transform).toEqual({ position: [0, 3, 0] });
    });
});

describe("a component3d painted with Paint3D", () => {
    const Panel = component3d({
        key: "paintedPanel3d",
        state: { ...Paint3D.state },
        defaults: { fill: "tomato", stroke: { weight: 5, fill: "black" } },
        commands: { ...Paint3D.commands },
        render: (ctx, s) => {
            const g3 = new Graphics3D().box({ width: 1, height: 1, depth: 1, material: Paint3D.material(s.fill) });
            ctx.draw(Paint3D.lines(g3, s.stroke, EDGE));
        },
    });

    it("takes fill and stroke as a 2D shape does, and has their commands", () => {
        const node = new Panel({ fill: "#00ff00" }) as unknown as Node3D;
        const scene = new Scene3D();
        node.render(scene);
        const drawn = scene.ops().filter((op) => op.kind === "mesh" || op.kind === "line");
        expect(drawn.map((op) => op.kind)).toEqual(["mesh", "line"]);
        expect((drawn[0] as { material: LitMaterial3D }).material.fill).toEqual([0, 1, 0, 1]);
        expect(Object.keys(Paint3D.commands)).toEqual(["fillTo", "strokeTo"]);
    });
});
