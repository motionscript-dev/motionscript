import { describe, expect, it } from "vitest";
import { Graphics3D, Scene3D } from "@motionscript/core";
import { drawsIn } from "../chosen";

describe("drawsIn", () => {
    const scene = new Scene3D();
    const node = (id: string, name: string | undefined, inside: () => void) => { scene.begin({ id, name, transform: {} }); inside(); scene.end(); };
    const box = () => scene.draw(new Graphics3D().box());
    node("a", "hero", () => { box(); node("b", undefined, box); });
    node("c", "other", box);
    const ops = scene.ops(), at = ops.flatMap((op, i) => (op.kind === "mesh" ? [i] : []));

    it("tells the draws of a node, and of all in it, by its key or its id", () => {
        const meshes = (...names: string[]) => drawsIn(ops, names, []).draws.filter((i) => at.includes(i)).map((i) => at.indexOf(i));
        expect(meshes("hero")).toEqual([0, 1]);
        expect(meshes("a")).toEqual([0, 1]);
        expect(meshes("b", "other")).toEqual([1, 2]);
    });

    it("names what isn't there", () => {
        expect(drawsIn(ops, ["hero", "villain"], []).missing).toEqual(["villain"]);
    });

    it("counts a scatter as the draws it became", () => {
        const scattered = [{ kind: "push", transform: { key: "a" } }, { kind: "scatter" }, { kind: "pop" }, { kind: "push", transform: { key: "c" } }, { kind: "mesh" }, { kind: "pop" }] as unknown as typeof ops;
        expect(drawsIn(scattered, ["c"], [3]).draws).toContain(6);
        expect(drawsIn(scattered, ["a"], [3]).draws).toEqual([0, 1, 2, 3]);
    });
});
