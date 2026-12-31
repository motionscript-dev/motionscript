import { describe, expect, it } from "vitest";

import { Graphics3D } from "@/render3d/graphics3d";
import { identity4 } from "@/render3d/matrix4";
import { drawnBox3D, nodePlace3D } from "@/render3d/place3d";
import { Scene3D } from "@/render3d/scene3d";

describe("where a node of a scene is", () => {
    const scene = () => {
        const s = new Scene3D();
        s.begin({ id: "rig", transform: { key: "rig", position: [0, 10, 0], rotation: [0, 90, 0] } } as never);
        s.begin({ id: "mug", transform: { key: "mug", position: [2, 0, 0] } } as never);
        s.draw(new Graphics3D().box({ width: 1, height: 2, depth: 1, position: [0, 1, 0] }));
        s.end();
        s.begin({ id: "bulb", transform: { key: "bulb", position: [0, 3, 0] } } as never);
        s.light({ type: "lamp" });
        s.end();
        s.end();
        return s;
    };
    const at = (id: string) => {
        const p = nodePlace3D(scene(), id);
        return p && [p.x, p.y, p.z].map((v) => Math.round(v * 1e6) / 1e6 + 0);
    };

    it("is the middle of what it draws, or its origin where it draws nothing", () => {
        expect(at("mug")).toEqual([0, 11, -2]);
        expect(at("rig")).toEqual([0, 11, -2]);
        expect(at("bulb")).toEqual([0, 13, 0]);
        expect(at("nobody")).toBeNull();
    });
});

describe("how much room a line takes", () => {
    const box = (stroke: object) => drawnBox3D(new Graphics3D().line({ points: [[0, 0, 0], [1, 0, 0]], stroke }).ops()[0]!, identity4());

    it("is its points, and its width where that is in metres", () => {
        expect(box({ weight: 40 })).toEqual({ min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 0, z: 0 } });
        expect(box({ weight: 0.5, weightUnit: "m" })).toEqual({ min: { x: -0.25, y: -0.25, z: -0.25 }, max: { x: 1.25, y: 0.25, z: 0.25 } });
    });
});
