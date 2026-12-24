import { beforeAll, describe, expect, it } from "vitest";
import { Graphics3D, Scene3D, Solid } from "@motionscript/core";
import { glbOf } from "../glb";
import { modelDecoders } from "../decoders";
import { readGltf } from "../gltf";
import { type BuildSolid, connect, madeSolid, type ModelerExports } from "../modeler";

const { readFileSync } = await import("node:fs" as string);
let build: BuildSolid;
beforeAll(async () => {
    const { instance } = await WebAssembly.instantiate(readFileSync(new URL("../../../pkg/ms_model.wasm", import.meta.url)), {});
    build = connect(instance.exports as unknown as ModelerExports);
});
const solid = (s: Solid) => madeSolid(s.faced().key, build(s.faced().key)).mesh;

describe("a scene as a GLB", () => {
    it("has each named part of a solid as a material, where it stands", async () => {
        const scene = new Scene3D();
        const jar = Solid.box({ part: "glass" }).subtract(Solid.sphere({ radius: 0.6, part: "inside" }));
        scene.begin({ id: "jar", transform: { position: [1, 2, 3] } } as never);
        scene.draw(new Graphics3D()
            .shape(jar, { fill: "#ff0000", roughness: 0.25, parts: { inside: { fill: "#0000ff80", metalness: 1 } } })
            .shape(Solid.box(), { fill: "white", parts: { top: { fill: "lime" } } }));
        scene.end();
        const { bytes, left } = glbOf(scene, { solid });
        expect(left).toEqual([]);
        const file = await readGltf(bytes, { file: () => Promise.reject(new Error("nothing is beside it")), image: () => Promise.reject(new Error("no pictures")), decoders: modelDecoders });
        expect(file.nodes.map((n) => [n.name, n.position])).toEqual([["jar", [1, 2, 3]], ["jar", [1, 2, 3]]]);
        const [first, second] = file.meshes;
        const looks = first.primitives.map((p) => file.materials[p.material]);
        expect(looks.map((m) => m.name)).toEqual(["glass", "inside"]);
        expect(looks[0].material).toMatchObject({ roughness: 0.25, metalness: 0 });
        expect(looks[1].material).toMatchObject({ metalness: 1, opacity: expect.closeTo(0.5, 2) });
        expect(second.primitives).toHaveLength(6);
        const mesh = solid(jar)!;
        expect(first.primitives[0].geometry.position).toEqual(mesh.position);
    });

    it("says what it leaves out", () => {
        const scene = new Scene3D();
        scene.draw(new Graphics3D().model({ src: "chair.glb" }));
        const { bytes, left } = glbOf(scene, { solid });
        expect(left).toEqual(['the model file "chair.glb"']);
        expect(new DataView(bytes.buffer).getUint32(8, true)).toBe(bytes.length);
    });
});
