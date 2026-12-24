import { afterEach, describe, expect, it, vi } from "vitest";

import { Callout3D } from "@/components/builtins/three/callout3d";
import { Box3D, Group3D } from "@/components/builtins/three/three";
import { Scene3D, type Scene3DOp } from "@/render3d/scene3d";

type Mesh = Extract<Scene3DOp, { kind: "mesh" }>;

/** What the callout in a box 2 wide, 4 high and 1 deep draws. */
function callout(props: object, parent: object = {}): Mesh {
    const scene = new Scene3D();
    new Box3D({ width: 2, height: 4, ...parent, children: [new Callout3D(props as never)] } as never).render(scene);
    const meshes = scene.ops().filter((op): op is Mesh => op.kind === "mesh");
    expect(meshes).toHaveLength(2);
    return meshes[1];
}

afterEach(() => vi.restoreAllMocks());

describe("Callout3D", () => {
    it("stands at the node's origin, at a place in its box, or on one of its parts", () => {
        expect(callout({}).transform!.position).toEqual({ x: 0, y: 0, z: 0 });
        expect(callout({ at: [1, -1, 0] }).transform!.position).toEqual({ x: 1, y: -2, z: 0 });
        expect(callout({ part: "top" }).transform!.position).toEqual({ x: 0, y: 2, z: 0 });
        expect(callout({ part: "lid", at: [-1, 0, 0] }, { faces: undefined, position: [9, 9, 9] }).transform!.position).toEqual({ x: 0, y: 0, z: 0 });
    });

    it("says once which parts there are when the name is wrong", () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => { });
        const box = () => callout({ id: "tag", part: "ltop" });
        box();
        box();
        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn.mock.calls[0][0]).toContain('"right", "left", "top"');
    });

    it("draws over everything, casts nothing, and keeps one picture of its words", () => {
        const a = callout({ text: "Door", fontFamily: "Inter", behind: 0.3 }), b = callout({ text: "Door", fontFamily: "Inter", opacity: 0.5 });
        expect(a).toMatchObject({ transform: { shadow: false }, material: { depthTest: false, uniforms: { behind: 0.3 } } });
        const picture = (m: Mesh) => (m.material as unknown as { textures: { card: unknown } }).textures.card;
        expect(picture(a)).toBe(picture(b));
    });

    it("has its own origin to go by in a group that draws nothing", () => {
        const scene = new Scene3D();
        new Group3D({ children: [new Callout3D({ at: [1, 1, 1] } as never)] } as never).render(scene);
        expect(scene.ops().find((op): op is Mesh => op.kind === "mesh")!.transform!.position).toEqual({ x: 0, y: 0, z: 0 });
    });
});
