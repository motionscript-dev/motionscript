import { describe, expect, it } from "vitest";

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

describe("Callout3D", () => {
    it("stands at the node's origin, at a place in its box, or on one of its parts", () => {
        expect(callout({}).transform!.position).toEqual({ x: 0, y: 0, z: 0 });
        expect(callout({ at: [1, -1, 0] }).transform!.position).toEqual({ x: 1, y: -2, z: 0 });
        expect(callout({ part: "top" }).transform!.position).toEqual({ x: 0, y: 2, z: 0 });
        expect(callout({ part: "lid", at: [-1, 0, 0] }, { faces: undefined, position: [9, 9, 9] }).transform!.position).toEqual({ x: 0, y: 0, z: 0 });
    });

    it("names the part it is there for, so that the renderer can say when there is none", () => {
        expect(callout({ part: "ltop" }).about).toBe("ltop");
        expect(callout({}).about).toBeUndefined();
    });

    it("gives the words the room they take, in the font they are set in", () => {
        const picture = (text: string, letter: number) => {
            const box = new Box3D({ children: [new Callout3D({ text, fontFamily: "Inter" } as never)] } as never);
            // As a stage that was laid out leaves it.
            (box as unknown as { lastMeasure: object }).lastMeasure = { measurer: { measureText: (t: string, size: number) => ({ width: t.length * size * letter, height: size }) } };
            const scene = new Scene3D();
            box.render(scene);
            const op = scene.ops().filter((o): o is Mesh => o.kind === "mesh")[1];
            const { width, height } = (op.material as unknown as { textures: { card: { width: number; height: number } } }).textures.card;
            return { width, height, card: (op.material as unknown as { uniforms: { card: number[] } }).uniforms.card };
        };
        // Wider than most letters are.
        expect(picture("MWMWMWMWMWMW", 0.95).width).toBeGreaterThanOrEqual(12 * 64 * 0.95);
        expect(picture("illilliillii", 0.25).width).toBeLessThan(12 * 64 * 0.35);
        // What is too long for a picture is drawn smaller in it, and as large on screen.
        const long = picture("M".repeat(60), 0.9), one = picture("M", 0.9);
        expect(long.width).toBe(2048);
        expect(long.height).toBeLessThan(one.height);
        expect(long.card[0]).toBeCloseTo((60 * 64 * 0.9 + 16) / 2, -2);
        expect(long.card[1]).toBeCloseTo(one.card[1], 0);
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
