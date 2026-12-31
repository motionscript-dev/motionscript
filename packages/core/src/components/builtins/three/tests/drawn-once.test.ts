import { describe, expect, it } from "vitest";
import { Box3D, Group3D, Sphere3D } from "@/components/builtins/three/three";
import type { Node3D } from "@/components/trees/three/node3d";
import { withTheme } from "@/attributes/shape/fill/color/parser";
import { Mat } from "@/render3d/builders";
import { Scene3D, type Scene3DOp } from "@/render3d/scene3d";
import { forEachTexture3D } from "@/render3d/walk";

function record(node: Node3D<never> | Node3D): readonly Scene3DOp[] {
    const scene = new Scene3D();
    node.render(scene);
    return scene.ops();
}
const mesh = (ops: readonly Scene3DOp[]) => ops.find((op) => op.kind === "mesh")!;

describe("a form whose props stay", () => {
    it("draws the very thing it drew, and stands where it is moved to", () => {
        const box = new Box3D({ width: 2, fill: "red" }), first = record(box);
        box.set({ x: 4 });
        const then = record(box);
        expect(mesh(then)).toBe(mesh(first));
        expect(then[0]).toMatchObject({ transform: { position: { x: 4, y: 0, z: 0 } } });
        expect(first[0]).toMatchObject({ transform: { position: { x: 0, y: 0, z: 0 } } });
    });

    it("draws what a new one of the same props does, after any of them changed", () => {
        let turn = 0, wide = 1;
        const given = { width: () => wide, rotationZ: () => turn }, box = new Box3D(given as never), group = new Group3D({ children: [box] });
        const props: Record<string, unknown> = {};
        const steps: Record<string, unknown>[] = [
            { fill: "red" }, { roughness: 0.2 }, { height: 3 }, { shadow: false }, { shadow: { cast: false } }, { material: Mat.lit({ ior: 1.4 }) }, { fill: "blue" },
            { scaleX: 2, lookAt: [1, 2, 3] }, { quaternion: { x: 0, y: 1, z: 0, w: 0 } }, { quaternion: { x: 0, y: 0, z: 0, w: 1 } }, { visible: false }, { opacity: 0.5, renderOrder: 2 }, { parts: { top: { fill: "red" } } }, { width: 3 },
        ];
        for (const step of [{}, ...steps]) {
            Object.assign(props, step);
            box.set(step as never);
            turn += 10;
            wide += 0.5;
            for (let again = 0; again < 2; again++) {
                const fresh = new Group3D({ id: group.id, children: [new Box3D({ ...given, ...props, id: box.id } as never)] });
                expect(record(group)).toEqual(record(fresh));
            }
        }
    });

    it("sees what is written into an object it was given", () => {
        const material = { type: "lit", fill: "red", roughness: 0.1 }, ball = new Sphere3D({ material: material as never });
        record(ball);
        material.roughness = 0.9;
        expect(mesh(record(ball))).toMatchObject({ material: { roughness: 0.9 } });
    });

    it("is drawn again under another theme", () => {
        const box = new Box3D({ fill: "red" }), first = mesh(withTheme({ colors: { brand: "red" } }, () => record(box)));
        expect(mesh(withTheme({ colors: { brand: "blue" } }, () => record(box)))).not.toBe(first);
    });
});

describe("the pictures of a scene", () => {
    it("are found beside what has none", () => {
        const found = (...of: Node3D[]) => {
            const scene = new Scene3D(), out: unknown[] = [];
            for (const node of of) node.render(scene);
            forEachTexture3D(scene, (t) => out.push(t));
            return out.length;
        };
        const plain = () => new Box3D({ fill: "red" }) as unknown as Node3D, pictured = () => new Box3D({ material: Mat.lit({ maps: { color: "a.png" } }) }) as unknown as Node3D;
        expect(found(plain())).toBe(0);
        expect(found(plain(), pictured(), plain())).toBe(1);
        expect(found(new Box3D({ fill: "red", parts: { top: Mat.lit({ maps: { color: "a.png" } }) } }) as unknown as Node3D)).toBe(1);
    });
});
