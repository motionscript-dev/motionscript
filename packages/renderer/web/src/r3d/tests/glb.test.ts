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

describe("what glTF asks of a file", () => {
    const pictures = { image: () => null, png: () => Uint8Array.of(137), measure: () => new Float32Array(4 * 4).fill(1) };
    const checks = { width: 1, height: 1, data: [9, 9, 9, 255] };
    const plane = { type: "buffer" as const, position: [-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], normal: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1], uv: [0, 0, 1, 0, 1, 1, 0, 1], index: [0, 1, 2, 0, 2, 3] };
    const write = (g3: Graphics3D, transform?: object) => {
        const scene = new Scene3D();
        scene.begin({ id: "it", transform } as never);
        scene.draw(g3);
        scene.end();
        const { bytes, left } = glbOf(scene, { solid, pictures });
        const size = new DataView(bytes.buffer).getUint32(12, true);
        const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + size)));
        const values = (i: number) => {
            const a = json.accessors[i], v = json.bufferViews[a.bufferView];
            const at = 28 + size + v.byteOffset + (a.byteOffset ?? 0), n = a.count * { SCALAR: 1, VEC2: 2, VEC3: 3 }[a.type as "SCALAR"];
            const raw = bytes.slice(at, at + n * 4).buffer;
            return [...(a.componentType === 5125 ? new Uint32Array(raw) : new Float32Array(raw))];
        };
        const first = json.meshes?.[0].primitives[0];
        const of = (name: string) => values(first.attributes[name]);
        // Rules that hold for all of them.
        for (const { primitives } of json.meshes ?? []) {
            for (const p of primitives) {
                const position = json.accessors[p.attributes.POSITION], index = values(p.indices);
                expect([...position.min, ...position.max].every(Number.isFinite)).toBe(true);
                expect(index.length % 3).toBe(0);
                expect(Math.max(...index)).toBeLessThan(position.count);
                for (const a of Object.values(p.attributes) as number[]) expect(json.accessors[a].count).toBe(position.count);
                if (p.attributes.NORMAL !== undefined) for (let i = 0, n = values(p.attributes.NORMAL); i < n.length; i += 3) expect(Math.hypot(n[i], n[i + 1], n[i + 2])).toBeCloseTo(1, 5);
            }
        }
        for (const m of json.materials ?? []) for (const v of [...m.pbrMetallicRoughness.baseColorFactor, ...(m.emissiveFactor ?? [])]) expect(v >= 0 && v <= 1).toBe(true);
        return { json, left, first, of, index: () => values(first.indices) };
    };

    it("lays one mesh twice where its pictures differ in size", () => {
        const { json, left } = write(new Graphics3D().shape(plane, { material: { maps: { color: checks, size: 0.5 } } }).shape(plane, { material: { maps: { color: checks, size: 0.1 } } }).shape(plane, { material: { maps: { color: checks, size: 0.5 } } }));
        expect(left).toEqual([]);
        expect(json.nodes.map((n: { mesh: number }) => n.mesh)).toEqual([0, 1, 0]);
        expect(json.meshes[0].primitives[0].attributes.TEXCOORD_0).not.toBe(json.meshes[1].primitives[0].attributes.TEXCOORD_0);
        expect(json.meshes[0].primitives[0].attributes.POSITION).toBe(json.meshes[1].primitives[0].attributes.POSITION);
    });

    it("lays a picture in `fill` by its own uvs beside maps that have a size, and leaves out one over the object", () => {
        const sized = { normal: checks, size: 0.5 };
        const side = write(new Graphics3D().shape(plane, { material: { fill: checks, maps: sized } }));
        expect(side.left).toEqual([]);
        expect(side.json.materials[0].pbrMetallicRoughness.baseColorTexture.texCoord).toBe(1);
        // glTF counts v from the top.
        expect(side.of("TEXCOORD_1")).toEqual(plane.uv.map((v, i) => (i % 2 ? 1 - v : v)));
        expect(side.of("TEXCOORD_0")).not.toEqual(plane.uv);
        const over = write(new Graphics3D().shape(plane, { material: { fill: checks, fillSpan: "object" } }));
        expect(over.left).toEqual(["pictures laid over a whole object"]);
        expect(over.json.materials[0].pbrMetallicRoughness).not.toHaveProperty("baseColorTexture");
    });

    it("has the colours of points, and of each copy", () => {
        const color = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0.5, 0.5, 0.5];
        expect(write(new Graphics3D().shape({ ...plane, color }, { material: { vertexColors: true } })).of("COLOR_0")).toEqual(color);
        expect(write(new Graphics3D().shape({ ...plane, color })).first.attributes).not.toHaveProperty("COLOR_0");
        const copies = write(new Graphics3D().instances(plane, { fill: "white" }, [{}, {}, {}], { colors: ["red", "lime"] }));
        expect(copies.json.nodes.map((n: { mesh: number }) => copies.json.materials[copies.json.meshes[n.mesh].primitives[0].material].pbrMetallicRoughness.baseColorFactor)).toEqual([[1, 0, 0, 1], [0, 1, 0, 1], [1, 1, 1, 1]]);
    });

    it("writes a mesh that leans where it is, as no node of glTF can", () => {
        const turned = new Graphics3D().shape(plane, { rotation: [0, 0, 45] });
        const straight = write(turned, { scale: [2, 2, 2] });
        expect(straight.json.nodes[0]).toHaveProperty("matrix");
        const { json, of, index } = write(turned, { scale: [2, 1, 1] });
        expect(json.nodes[0]).not.toHaveProperty("matrix");
        expect(of("POSITION").slice(0, 3)).toEqual([expect.closeTo(0, 5), expect.closeTo(-Math.SQRT2, 5), 0]);
        expect(of("POSITION").slice(3, 6)).toEqual([expect.closeTo(2 * Math.SQRT2, 5), expect.closeTo(0, 5), 0]);
        expect(index()).toEqual(plane.index);
        // Mirrored, its corners go round the other way, as a reader has them for such a node.
        const mirrored = write(turned, { scale: [-2, 1, 1] });
        expect(mirrored.index()).toEqual([0, 2, 1, 0, 3, 2]);
        expect(mirrored.of("NORMAL").slice(0, 3)).toEqual([0, 0, 1].map((v) => expect.closeTo(v)));
        const tilted = write(new Graphics3D().shape(plane, { rotation: [45, 0, 0] }), { scale: [1, 2, 1] });
        const [x, y, z] = tilted.of("NORMAL");
        // Square to the leaning plane, which goes up by 2 for each 1 it goes back.
        expect([x, y * 2 + z]).toEqual([expect.closeTo(0, 5), expect.closeTo(0, 5)]);
        expect(write(new Graphics3D().shape(plane), { scale: 0 }).json.nodes).toBeUndefined();
    });

    it("turns what is seen from behind inside out, and has normals for each shading", () => {
        const back = write(new Graphics3D().shape(plane, { material: { faces: "back" } }));
        expect([back.index(), back.of("NORMAL").slice(0, 3)]).toEqual([[0, 2, 1, 0, 3, 2], [0, 0, -1].map((v) => expect.closeTo(v))]);
        expect(write(new Graphics3D().shape(plane, { material: { flat: true } })).first.attributes).not.toHaveProperty("NORMAL");
        const roof = { type: "buffer" as const, position: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1], index: [0, 1, 2, 0, 3, 1], computeNormals: true };
        expect(write(new Graphics3D().shape(roof)).of("NORMAL").slice(0, 3)).toEqual([0, Math.SQRT1_2, Math.SQRT1_2].map((v) => expect.closeTo(v)));
        expect(write(new Graphics3D().shape({ ...plane, normal: [0, 0, 2, 0, 0, 0, 0, NaN, 1, 0, 0, 1] })).of("NORMAL")).toEqual([0, 0, 1, 0, 1, 0, 0, 0, 1, 0, 0, 1]);
    });

    it("leaves out triangles that aren't whole", () => {
        const odd = (more: object) => write(new Graphics3D().shape({ ...plane, ...more }));
        for (const [more, index] of [[{ index: [0, 1, 2, 0, 2, 99] }, [0, 1, 2]], [{ index: [0, 1, 2, 0, 2] }, [0, 1, 2]], [{ position: plane.position.with(3, NaN) }, [0, 2, 3]]] as const) {
            const it = odd(more);
            expect(it.index()).toEqual(index);
            expect(it.left).toEqual(["triangles with a corner that isn't there"]);
        }
        const parts = [{ name: "a", start: 0, count: 3 }, { name: "b", start: 3, count: 3 }];
        expect(odd({ parts, index: [0, 1, 99, 0, 2, 3] }).json.meshes[0].primitives).toHaveLength(1);
        expect(odd({ uv: [0, 0] }).first.attributes).not.toHaveProperty("TEXCOORD_0");
    });

    it("keeps numbers where glTF has them", () => {
        const { json, left } = write(new Graphics3D().shape(plane, { fill: [2, 1, 1, 1], emission: [4, 2, 1, 1], emissionStrength: 2 }));
        expect(left).toEqual(["how much brighter than white a colour is"]);
        const [m] = json.materials, light = ((4 + 0.055) / 1.055) ** 2.4;
        expect(m.emissiveFactor[0]).toBe(1);
        expect(m.extensions.KHR_materials_emissive_strength.emissiveStrength).toBeCloseTo(light * 2);
        const glass = write(new Graphics3D().shape(plane, { material: { glass: { thickness: 0.2, tint: "red", tintDepth: 0 } } }));
        expect(glass.json.materials[0].extensions.KHR_materials_volume).toMatchObject({ attenuationDistance: 0.2 });
    });

    it("tells of a cut-off it has no room for, and of pictures that repeat each in its way", () => {
        expect(write(new Graphics3D().shape(plane, { opacity: 0.8, material: { alphaTest: 0.5 } })).left).toEqual(["where a surface that is see-through as well is cut off (`alphaTest`)"]);
        expect(write(new Graphics3D().shape(plane, { material: { alphaTest: 0.5 } })).json.materials[0]).toMatchObject({ alphaMode: "MASK", alphaCutoff: 0.5 });
        expect(write(new Graphics3D().shape(plane, { material: { maps: { roughness: { ...checks, wrapS: "clamp" }, metalness: { ...checks, wrapS: "repeat" } } } })).left).toEqual(["how each picture of a surface repeats, where they differ"]);
    });
});
