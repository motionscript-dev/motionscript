import { beforeAll, describe, expect, it } from "vitest";
import { Graphics3D, Scene3D, Solid } from "@motionscript/core";
import { glbOf } from "../glb";
import type { Pixels } from "../glb-pictures";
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

    it("has every plain shape, whatever faces it has", () => {
        for (const s of [Solid.sphere(), Solid.cylinder(), Solid.cone(), Solid.torus(), Solid.torusKnot(), Solid.capsule(), Solid.lathe({ points: [[0, 0], [1, 0], [0.5, 2]] }), Solid.circle(), Solid.ring({ sweep: 90 }), Solid.sphere({ latitudeSweep: 90 })]) {
            const { bytes, left } = glbOf(new Scene3D().draw(new Graphics3D().shape(s)), { solid });
            expect(left, s.label).toEqual([]);
            expect(bytes.length).toBeGreaterThan(1000);
        }
    });

    it("keeps both sides of a double-sided material, and what no part covers", () => {
        const json = (scene: Scene3D) => {
            const { bytes } = glbOf(scene, { solid });
            const size = new DataView(bytes.buffer).getUint32(12, true);
            return JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + size)));
        };
        const sheet = json(new Scene3D().draw(new Graphics3D().plane({ material: { faces: "both" } }).plane({ material: { faces: "front" } })));
        expect(sheet.materials.map((m: { doubleSided?: boolean }) => m.doubleSided ?? false)).toEqual([true, false]);

        const quad = {
            type: "buffer" as const, position: new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]),
            index: new Uint32Array([0, 1, 2, 0, 2, 3]), parts: [{ name: "half", start: 3, count: 3 }],
        };
        const half = json(new Scene3D().draw(new Graphics3D().shape(quad, { fill: "red", parts: { half: { fill: "lime" } } })));
        expect(half.meshes[0].primitives.map((p: { indices: number }) => half.accessors[p.indices].count)).toEqual([3, 3]);
        expect(half.meshes[0].primitives[0].material).not.toBe(half.meshes[0].primitives[1].material);
    });

    it("gives copies the materials of their parts", () => {
        const { bytes } = glbOf(new Scene3D().draw(new Graphics3D().instances(Solid.box(), { fill: "red" }, [{}, { position: [2, 0, 0] }], { parts: { top: { fill: "lime" } } })), { solid });
        const { nodes, materials } = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + new DataView(bytes.buffer).getUint32(12, true))));
        expect([nodes.length, new Set(materials.map((m: object) => JSON.stringify({ ...m, name: "" }))).size]).toEqual([2, 2]);
    });

    it("packs its pictures as glTF has them, and says which it has no word for", () => {
        const made: Pixels[] = [];
        const pictures = { image: () => null, png: (p: Pixels) => { made.push(p); return Uint8Array.of(made.length); }, measure: () => { throw new Error("nothing is laid by size"); } };
        const dot = (r: number, g: number, b: number, a = 255, more = {}) => ({ width: 1, height: 2, data: [r, g, b, a, 0, 0, 0, a], ...more });
        const orm = dot(7, 8, 9);
        const json = (material: object) => {
            made.length = 0;
            const { bytes, left } = glbOf(new Scene3D().draw(new Graphics3D().box({ fill: "white", roughness: 1, metalness: 1, material })), { solid, pictures });
            return { left, json: JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + new DataView(bytes.buffer).getUint32(12, true)))) };
        };
        const apart = json({ maps: { color: dot(1, 2, 3), opacity: dot(0, 100, 0), roughness: dot(0, 50, 0), metalness: dot(0, 0, 60, 255, { flipY: true }) } });
        expect(apart.left).toEqual([]);
        // Rows of plain data come last row first.
        expect(made.map((p) => [...p.data])).toEqual([[0, 0, 0, 0, 1, 2, 3, 100], [255, 0, 60, 255, 255, 50, 0, 255]]);
        expect(apart.json.materials[0]).toMatchObject({ alphaMode: "BLEND", pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicRoughnessTexture: { index: 1 } } });

        const one = json({ maps: { occlusion: orm, roughness: orm, metalness: orm } });
        expect([one.json.images.length, one.json.materials[0].occlusionTexture.index, one.json.materials[0].pbrMetallicRoughness.metallicRoughnessTexture.index]).toEqual([1, 0, 0]);

        expect(json({ maps: { color: "lost.png" } }).left).toEqual(['the picture "lost.png", which isn\'t loaded']);
        expect(json({ maps: { color: orm, projection: "object" } }).left).toEqual(["pictures projected onto a mesh, which glTF lays by UVs"]);
        expect(json({ maps: { roughness: { noise: "fbm" } } }).left).toEqual(["noise in its materials"]);
    });

    it("says what it leaves out", () => {
        const scene = new Scene3D();
        scene.draw(new Graphics3D().model({ src: "chair.glb" }));
        const { bytes, left } = glbOf(scene, { solid });
        expect(left).toEqual(['the model file "chair.glb"']);
        expect(new DataView(bytes.buffer).getUint32(8, true)).toBe(bytes.length);
    });
});
