import { describe, expect, it } from "vitest";
import { Graphics3D, Scene3D, Solid, type Material3D } from "@motionscript/core";
import { lowestAtRest } from "../ground";

const FLAT: Material3D = { type: "lit", lighting: { type: "unlit" }, fill: "#fff" };
const measuring = { geometry: (g: never) => g, model: () => null, scatter: () => null };

const lowest = (draw: (g: Graphics3D) => void) => {
    const g = new Graphics3D(), scene = new Scene3D();
    draw(g);
    scene.draw(g);
    return lowestAtRest(scene, measuring as never);
};

describe("lowestAtRest", () => {
    const box = Solid.box({ width: 2, height: 2, depth: 2 });

    it("is the bottom of what is drawn, a flat-coloured thing's too", () => {
        expect(lowest((s) => s.mesh(box, { material: FLAT, position: [0, -3, 0] }))).toBeCloseTo(-4);
    });

    it("leaves out what is flat colour and takes no shadow, which stands on nothing", () => {
        const ink = (s: Graphics3D) => s.mesh(box, { material: FLAT, position: [0, -3, 0], shadow: false });
        expect(lowest((s) => { s.mesh(box, { material: { type: "lit" } }); ink(s); })).toBeCloseTo(-1);
        expect(lowest(ink)).toBeUndefined();
    });

    it("keeps a lit thing that casts none", () => {
        expect(lowest((s) => s.mesh(box, { material: { type: "lit" }, position: [0, -3, 0], shadow: false }))).toBeCloseTo(-4);
    });
});
