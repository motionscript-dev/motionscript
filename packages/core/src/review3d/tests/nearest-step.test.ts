import { describe, expect, it } from "vitest";
import { nearestStep3D } from "@/review3d/nearest-step";
import { partColors3D, reviewScene3D } from "@/review3d/review-scene";
import { partGeometry3D } from "@/review3d/scene-parts";
import { Graphics3D } from "@/render3d/graphics3d";
import { Scene3D } from "@/render3d/scene3d";
import { Solid } from "@/render3d/solid/solid";

const at = (x: number, y: number, z: number) => ({ x, y, z });

describe("nearestStep3D", () => {
    it("names the step whose surface is there, through what moves and works on it", () => {
        const body = Solid.cylinder({ radius: 0.5, height: 1 }).named("body");
        const spout = Solid.tube({ points: [[0.4, 0, 0], [0.9, 0.4, 0]], radius: 0.05 }).named("spout");
        const kettle = body.union(spout).bevel(0.01).move([10, 0, 0]);
        expect(nearestStep3D(kettle, at(10.9, 0.45, 0))).toEqual({ op: "tube", step: "spout" });
        expect(nearestStep3D(kettle, at(9.5, 0, 0))).toEqual({ op: "cylinder", step: "body" });
    });

    it("asks only the steps that have the material that shows", () => {
        const cab = Solid.box({ width: 1, height: 1, depth: 1 }).named("cab");
        const frame = Solid.box({ width: 1.02, height: 0.1, depth: 1.02, position: [0, 0.4, 0], part: "frame" }).named("rim");
        const truck = cab.union(frame), spot = at(0.5, 0.47, 0);
        expect(nearestStep3D(truck, spot, { name: "frame", names: ["frame"] })?.step).toBe("rim");
        expect(nearestStep3D(truck, at(0.51, 0.4, 0), { name: undefined, names: ["frame"] })?.step).toBe("cab");
        expect(nearestStep3D(truck, spot, { name: "glass", names: ["glass"] })).toEqual(nearestStep3D(truck, spot));
    });

    it("tells what is cut out from what it is cut out of", () => {
        const wall = Solid.box({ width: 4, height: 3, depth: 0.2 }).named("wall").subtract(Solid.box({ width: 1, height: 2, depth: 1, position: [0, -0.5, 0] }).named("door"));
        expect(nearestStep3D(wall, at(0.5, 0, 0))?.step).toBe("door");
        expect(nearestStep3D(wall, at(2, 1, 0))?.step).toBe("wall");
    });

    it("counts a sculpture's edits, on both sides of its symmetry", () => {
        const cat = Solid.sculpt({
            symmetry: "x",
            edits: [
                { op: "sphere", radius: [1, 0.8, 1] }, { op: "smooth", radius: 0.2, amount: 0.1 },
                { op: "tube", name: "ear", points: [[0.4, 0.6, 0], at(0.5, 1.4, 0)], radius: [0.2, 0.05] },
                { op: "sphere", name: "nose", radius: 0.1, position: [0, 0, 1], once: true },
            ],
        }).named("cat");
        expect(nearestStep3D(cat, at(0.5, 1.45, 0))).toEqual({ op: "tube", step: "cat", edit: 2, name: "ear" });
        expect(nearestStep3D(cat, at(-0.5, 1.45, 0))?.name).toBe("ear");
        expect(nearestStep3D(cat, at(0, 0, 1.1))?.edit).toBe(3);
        expect(nearestStep3D(cat, at(0, -0.8, 0))?.edit).toBe(0);
    });
});

describe("partColors3D and partGeometry3D", () => {
    it("tell the colours that the parts look draws, and where each part stands", () => {
        const scene = new Scene3D();
        scene.begin({ id: "left" });
        scene.draw(new Graphics3D().box({ width: 1, height: 1, depth: 1, position: [2, 0, 0] }));
        scene.end();
        scene.begin({ id: "right" });
        scene.draw(new Graphics3D().box({ width: 1, height: 1, depth: 1 }).sphere({ radius: 1 }));
        scene.end();
        const colours = partColors3D(scene, { omit: new Set([1]) });
        const drawn = reviewScene3D(scene, { look: "parts", omit: new Set([1]) }).ops().filter((op) => op.kind === "mesh");
        expect(colours).toHaveLength(2);
        const hex = drawn.map((op) => (op.material as unknown as { fill: string }).fill);
        expect(colours.map(({ color }) => `#${color.map((v) => v.toString(16).padStart(2, "0")).join("")}`)).toEqual(hex);
        expect(partGeometry3D(scene, 1)!.worlds[0][12]).toBe(2);
        expect(partGeometry3D(scene, 0)).toBeNull();
    });
});
