import { describe, expect, it } from "vitest";
import { Graphics3D, Mat, Scene3D } from "@motionscript/core";

import { encodeScene3D } from "../encode";
import { GeometryTable } from "../geometry-table";
import { modelDecoders } from "../decoders";
import { type ModelFile, type ModelSource, readGltf } from "../gltf";
import { modelGeometry, poseModel } from "../model";
import { withClusters } from "../model-file";

type Json = Record<string, any>;
const WIDTH: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
const TYPES = [[Int8Array, 5120], [Uint8Array, 5121], [Int16Array, 5122], [Uint16Array, 5123], [Uint32Array, 5125], [Float32Array, 5126]] as const;

/** A `.glb` in the making. */
class Glb {
    json: Json = { asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [] }], nodes: [], meshes: [], accessors: [], bufferViews: [], materials: [], buffers: [{}] };
    private bytes: number[] = [];
    view(data: ArrayBufferView, extra: Json = {}): number {
        while (this.bytes.length % 4) this.bytes.push(0);
        const b = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
        this.json.bufferViews.push({ buffer: 0, byteOffset: this.bytes.length, byteLength: b.length, ...extra });
        this.bytes.push(...b);
        return this.json.bufferViews.length - 1;
    }
    acc(data: ArrayBufferView & ArrayLike<number>, type: string, extra: Json = {}, view: Json = {}): number {
        const componentType = TYPES.find(([t]) => data instanceof t)![1];
        this.json.accessors.push({ bufferView: this.view(data, view), componentType, count: data.length / WIDTH[type], type, ...extra });
        return this.json.accessors.length - 1;
    }
    node(n: Json, root = true): number {
        this.json.nodes.push(n);
        if (root) this.json.scenes[0].nodes.push(this.json.nodes.length - 1);
        return this.json.nodes.length - 1;
    }
    mesh(...primitives: Json[]): number {
        return this.json.meshes.push({ primitives }) - 1;
    }
    file(): Uint8Array {
        while (this.bytes.length % 4) this.bytes.push(0);
        this.json.buffers[0].byteLength = this.bytes.length;
        let text = JSON.stringify(this.json);
        text += " ".repeat((4 - (text.length % 4)) % 4);
        const out = new Uint8Array(28 + text.length + this.bytes.length), dv = new DataView(out.buffer);
        [0x46546c67, 2, out.length, text.length, 0x4e4f534a].forEach((v, i) => dv.setUint32(i * 4, v, true));
        out.set(new TextEncoder().encode(text), 20);
        dv.setUint32(20 + text.length, this.bytes.length, true);
        dv.setUint32(24 + text.length, 0x004e4942, true);
        out.set(this.bytes, 28 + text.length);
        return out;
    }
}

const source: ModelSource = {
    file: (uri) => Promise.reject(new Error(`no ${uri}`)),
    image: (index) => Promise.resolve(`picture-${index}`),
    decoders: modelDecoders,
};
const read = (g: Glb, from: ModelSource = source): Promise<ModelFile> => readGltf(g.file(), from);
const triangle = Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0]);
const position = (g: Glb) => g.acc(triangle, "VEC3");
const list = (a: ArrayLike<number> | undefined) => Array.from(a ?? []);
const at = (m: Float32Array, k = 0) => [...m.subarray(k * 16 + 12, k * 16 + 15)];

describe("readGltf", () => {
    it("reads interleaved, normalized, sparse and byte-indexed accessors", async () => {
        const g = new Glb();
        // Position and a normalized colour in one view of 16 bytes a vertex.
        const mixed = new Uint8Array(48), dv = new DataView(mixed.buffer);
        triangle.forEach((v, i) => dv.setFloat32(Math.floor(i / 3) * 16 + (i % 3) * 4, v, true));
        [[255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 51, 255]].forEach((c, i) => mixed.set(c, i * 16 + 12));
        const view = g.view(mixed, { byteStride: 16 });
        g.json.accessors.push({ bufferView: view, componentType: 5126, count: 3, type: "VEC3" });
        g.json.accessors.push({ bufferView: view, byteOffset: 12, componentType: 5121, normalized: true, count: 3, type: "VEC4" });
        g.json.accessors.push({
            componentType: 5126, count: 3, type: "VEC3",
            sparse: { count: 1, indices: { bufferView: g.view(Uint8Array.of(2)), componentType: 5121 }, values: { bufferView: g.view(Float32Array.of(7, 8, 9)) } },
        });
        g.node({ mesh: g.mesh({ attributes: { POSITION: 0, COLOR_0: 1, NORMAL: 2 }, indices: g.acc(Uint8Array.of(2, 1, 0), "SCALAR") }) });
        const { meshes, materials } = await read(g);
        const { geometry, material } = meshes[0].primitives[0];
        expect(list(geometry.position)).toEqual([...triangle]);
        expect(list(geometry.color!).map((v) => Math.round(v * 10) / 10)).toEqual([1, 0, 0, 0, 1, 0, 0, 0, 0.2]);
        expect(list(geometry.normal!)).toEqual([0, 0, 0, 0, 0, 0, 7, 8, 9]);
        expect(list(geometry.index!)).toEqual([2, 1, 0]);
        expect(materials[material].material).toMatchObject({ metalness: 1, roughness: 1 });
        expect(materials[material].material).not.toHaveProperty("flat");
    });

    it("reads numbers wherever in memory the file lies, and keeps none of it", async () => {
        const g = new Glb();
        const mixed = new Uint8Array(48), dv = new DataView(mixed.buffer);
        triangle.forEach((v, i) => dv.setFloat32(Math.floor(i / 3) * 16 + (i % 3) * 4, v, true));
        g.json.accessors.push({ bufferView: g.view(mixed, { byteStride: 16 }), componentType: 5126, count: 3, type: "VEC3" });
        g.node({ mesh: g.mesh({ attributes: { POSITION: 0, NORMAL: position(g) }, indices: g.acc(Uint16Array.of(0, 1, 2), "SCALAR") }) });
        const file = g.file();
        for (const ahead of [0, 1, 2]) {
            const room = new Uint8Array(file.length + ahead);
            room.set(file, ahead);
            const { geometry } = (await readGltf(room.subarray(ahead), source)).meshes[0].primitives[0];
            expect([list(geometry.position), list(geometry.normal), list(geometry.index)]).toEqual([[...triangle], [...triangle], [0, 1, 2]]);
            for (const of of [geometry.position, geometry.normal!]) expect((of as Float32Array).buffer.byteLength).toBe(36);
        }
    });

    it("says so where an accessor reaches past its data", async () => {
        const g = new Glb();
        g.node({ mesh: g.mesh({ attributes: { POSITION: position(g) } }) });
        g.json.accessors[0].count = 4;
        await expect(read(g)).rejects.toThrow(/past the end/);
    });

    it("turns strips, fans and loops into lists", async () => {
        const g = new Glb();
        const p = g.acc(Float32Array.from({ length: 12 }, (_, i) => i), "VEC3");
        g.node({ mesh: g.mesh(...[5, 6, 2, 0].map((mode) => ({ attributes: { POSITION: p }, mode }))) });
        const [strip, fan, loop, points] = (await read(g)).meshes[0].primitives;
        expect(list(strip.geometry.index!)).toEqual([0, 1, 2, 2, 1, 3]);
        expect(list(fan.geometry.index!)).toEqual([0, 1, 2, 0, 2, 3]);
        expect([loop.kind, ...list(loop.geometry.index)]).toEqual(["segments", 0, 1, 1, 2, 2, 3, 3, 0]);
        expect([points.kind, points.geometry.index]).toEqual(["points", undefined]);
    });

    it("reads materials, their textures and their extensions", async () => {
        const g = new Glb();
        g.json.images = [{ bufferView: g.view(Uint8Array.of(1, 2, 3)), mimeType: "image/png" }];
        g.json.samplers = [{ wrapS: 33071, wrapT: 33648, magFilter: 9728 }];
        g.json.textures = [{ source: 0, sampler: 0 }, { source: 0 }];
        g.json.materials = [{
            name: "paint", doubleSided: true, alphaMode: "MASK", alphaCutoff: 0.3, emissiveFactor: [1, 1, 1],
            pbrMetallicRoughness: { baseColorFactor: [0.2140411, 1, 0, 0.5], metallicFactor: 0.25, baseColorTexture: { index: 0, extensions: { KHR_texture_transform: { offset: [0.5, 0], scale: [2, 3], rotation: Math.PI / 2 } } }, metallicRoughnessTexture: { index: 1 } },
            normalTexture: { index: 1, scale: 0.5 }, occlusionTexture: { index: 1, strength: 0.7 },
            extensions: { KHR_materials_emissive_strength: { emissiveStrength: 4 }, KHR_materials_clearcoat: { clearcoatFactor: 0.8 }, KHR_materials_ior: { ior: 1.3 } },
        }, { alphaMode: "BLEND", pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 0.5] }, extensions: { KHR_materials_unlit: {} } }];
        g.json.extensionsUsed = ["KHR_materials_clearcoat", "KHR_materials_dispersion"];
        const n = g.acc(Float32Array.from({ length: 9 }, (_, i) => +(i % 3 === 2)), "VEC3");
        g.node({ mesh: g.mesh({ attributes: { POSITION: position(g), NORMAL: n }, material: 0 }, { attributes: { POSITION: position(g) }, material: 1 }) });
        const decoded: number[] = [];
        const { materials, meshes, unread } = await read(g, { ...source, image: async (i) => { decoded.push(i); return `picture-${i}`; } });
        const m = materials[0].material as Json;
        expect(m).toMatchObject({
            faces: "both", alphaTest: 0.3, metalness: 0.25, roughness: 1, coat: { amount: 0.8 }, ior: 1.3, emissionStrength: 4,
            relief: { normal: 0.5, occlusion: 0.7 },
            maps: {
                color: { src: "picture-0", flipY: false, colorSpace: "srgb", wrapS: "clamp", wrapT: "mirror", magFilter: "nearest", second: true },
                roughness: { src: "picture-0", colorSpace: "linear", wrapS: "repeat" },
            },
        });
        // The normals' picture says where the rest lie, and the colour's goes by itself.
        for (const key of ["offset", "repeat", "rotation"]) expect(m.maps).not.toHaveProperty(key);
        expect(m.fill[0]).toBeCloseTo(0.5, 4);
        expect(m).not.toHaveProperty("opacity");
        expect(m.maps.metalness).toBe(m.maps.roughness);
        // No normals: flat, but not where nothing is lit.
        expect(materials[meshes[0].primitives[1].material].material).toMatchObject({ lighting: { type: "unlit" }, transparent: true, opacity: 0.5 });
        expect(decoded).toEqual([0]);
        expect(unread).toEqual(["KHR_materials_dispersion"]);
    });

    it("reads the coordinates each picture names, and two places a material", async () => {
        const g = new Glb();
        g.json.images = [{ bufferView: g.view(Uint8Array.of(1, 2, 3)), mimeType: "image/png" }];
        g.json.textures = [{ source: 0 }];
        const at = (texCoord: number, transform?: object) => ({ index: 0, texCoord, ...(transform && { extensions: { KHR_texture_transform: transform } }) });
        g.json.materials = [
            { pbrMetallicRoughness: { baseColorTexture: at(0, { scale: [4, 4] }) }, occlusionTexture: at(1) },
            { pbrMetallicRoughness: { baseColorTexture: at(1) }, occlusionTexture: at(1) },
            { pbrMetallicRoughness: { baseColorTexture: at(0) }, occlusionTexture: at(0, { texCoord: 1, scale: [2, 1], offset: [0.5, 0] }) },
            { pbrMetallicRoughness: { baseColorTexture: at(0), metallicRoughnessTexture: at(1) }, occlusionTexture: at(1, { scale: [2, 2] }) },
            { pbrMetallicRoughness: { baseColorTexture: at(0) }, occlusionTexture: at(0) },
        ];
        const [first, second] = [g.acc(Float32Array.of(0, 0, 1, 0, 0, 1), "VEC2"), g.acc(Float32Array.of(0.25, 0.5, 0.75, 0.5, 0.25, 1), "VEC2")];
        g.node({ mesh: g.mesh(...g.json.materials.map((_: unknown, material: number) => ({ attributes: { POSITION: position(g), TEXCOORD_0: first, TEXCOORD_1: second }, material }))) });
        const { materials, meshes, unread } = await read(g, { ...source, image: async (i) => `picture-${i}` });
        const uvs = meshes[0].primitives.map(({ geometry }) => [list(geometry.uv), geometry.second && list(geometry.second)]);
        const [own, other] = [[0, 0, 1, 0, 0, 1], [0.25, 0.5, 0.75, 0.5, 0.25, 1]];
        expect(uvs).toEqual([[own, other], [other, undefined], [own, [1, 0.5, 2, 0.5, 1, 1]], [own, other], [own, undefined]]);
        expect(materials.slice(0, 5).map(({ material }) => [(material as Json).maps.color.second, (material as Json).maps.occlusion.second])).toEqual([[undefined, true], [undefined, undefined], [undefined, true], [undefined, undefined], [undefined, undefined]]);
        expect((materials[0].material as Json).maps.repeat).toEqual([4, 4]);
        expect(unread).toEqual(["a material whose pictures lie in more than two places"]);
    });

    it("reads sheen, anisotropy and iridescence", async () => {
        const g = new Glb();
        g.json.images = [{ bufferView: g.view(Uint8Array.of(1, 2, 3)), mimeType: "image/png" }];
        g.json.textures = [{ source: 0 }];
        g.json.materials = [{
            extensions: {
                KHR_materials_sheen: { sheenColorFactor: [1, 0.2140411, 0], sheenRoughnessFactor: 0.4 },
                KHR_materials_anisotropy: { anisotropyStrength: 0.6, anisotropyRotation: Math.PI / 2, anisotropyTexture: { index: 0 } },
                KHR_materials_iridescence: { iridescenceFactor: 1, iridescenceIor: 1.8, iridescenceThicknessMaximum: 800, iridescenceThicknessTexture: { index: 0 } },
            },
        }, { extensions: { KHR_materials_sheen: {}, KHR_materials_iridescence: { iridescenceFactor: 0 } } }];
        g.json.extensionsUsed = ["KHR_materials_sheen", "KHR_materials_anisotropy", "KHR_materials_iridescence"];
        g.node({ mesh: g.mesh({ attributes: { POSITION: position(g) }, material: 0 }, { attributes: { POSITION: position(g) }, material: 1 }) });
        const { materials, unread } = await read(g, { ...source, image: async (i) => `picture-${i}` });
        const m = materials[0].material as Json;
        expect(m).toMatchObject({
            sheen: { roughness: 0.4 },
            brushed: { amount: 0.6, angle: -90, map: { src: "picture-0", colorSpace: "linear" } },
            film: { amount: 1, ior: 1.8, thickness: [100, 800], map: { src: "picture-0", colorSpace: "linear" } },
        });
        expect(m.sheen.color[0]).toBeCloseTo(1, 4);
        expect(m.sheen.color[1]).toBeCloseTo(0.5, 4);
        // A black sheen and no film are the extensions' defaults: nothing to draw.
        const off = materials[1].material as Json;
        expect(off).not.toHaveProperty("sheen");
        expect(off).not.toHaveProperty("film");
        expect(unread).toEqual([]);
    });

    it("reads a .gltf with files beside it and data in its addresses", async () => {
        const g = new Glb();
        const p = position(g);
        g.node({ mesh: g.mesh({ attributes: { POSITION: p } }, { attributes: { POSITION: 1 } }) });
        const bin = new Uint8Array(triangle.buffer);
        g.json.buffers = [{ uri: "shape.bin", byteLength: 36 }, { uri: `data:application/octet-stream;base64,${btoa(String.fromCharCode(...bin))}`, byteLength: 36 }];
        g.json.bufferViews.push({ buffer: 1, byteLength: 36 });
        g.json.accessors.push({ bufferView: 1, componentType: 5126, count: 3, type: "VEC3" });
        const asked: string[] = [];
        const file = await readGltf(new TextEncoder().encode(JSON.stringify(g.json)), { ...source, file: async (uri) => { asked.push(uri); return bin; } });
        expect(asked).toEqual(["shape.bin"]);
        for (const { geometry } of file.meshes[0].primitives) expect(list(geometry.position)).toEqual([...triangle]);
    });

    it("refuses what it can't draw rather than drawing it wrong", async () => {
        const g = new Glb();
        g.json.extensionsRequired = ["KHR_materials_specular"];
        await expect(read(g)).rejects.toThrow("KHR_materials_specular");
        const old = new Glb();
        old.json.asset.version = "1.0";
        await expect(read(old)).rejects.toThrow("version 1.0");
    });
});

describe("poseModel", () => {
    const quarter = [0, 0, Math.SQRT1_2, Math.SQRT1_2];

    /** A node a unit along a spinning one, with two clips. */
    async function spinner(): Promise<ModelFile> {
        const g = new Glb();
        const child = g.node({ name: "arm", mesh: g.mesh({ attributes: { POSITION: position(g) } }), translation: [1, 0, 0] }, false);
        const spin = g.node({ name: "hub", children: [child], translation: [0, 5, 0] });
        const times = g.acc(Float32Array.of(0, 2), "SCALAR");
        const clip = (name: string, path: string, node: number, output: number, interpolation = "LINEAR") =>
            (g.json.animations ??= []).push({ name, samplers: [{ input: times, output, interpolation }], channels: [{ sampler: 0, target: { node, path } }] });
        clip("turn", "rotation", spin, g.acc(Float32Array.of(0, 0, 0, 1, 0, 0, 1, 0), "VEC4"));
        clip("step", "translation", spin, g.acc(Float32Array.of(0, 5, 0, 8, 5, 0), "VEC3"), "STEP");
        clip("ease", "translation", spin, g.acc(Float32Array.of(0, 0, 0, 0, 5, 0, 0, 0, 0, 0, 0, 0, 4, 5, 0, 0, 0, 0), "VEC3"), "CUBICSPLINE");
        return read(g);
    }

    it("places nodes by their parents, at a clip's explicit time", async () => {
        const file = await spinner();
        expect(at(poseModel(file)[0].matrices)).toEqual([1, 5, 0]);
        const [x, y] = at(poseModel(file, [{ clip: "turn", time: 1 }])[0].matrices);
        expect([x, y]).toEqual([expect.closeTo(0, 5), expect.closeTo(6, 5)]);
        // Past its end a clip goes round, and a first clip needs no name.
        expect(at(poseModel(file, [{ time: 3 }])[0].matrices)[1]).toBeCloseTo(6, 5);
        expect(at(poseModel(file, [{ clip: 0, time: -1 }])[0].matrices)[1]).toBeCloseTo(6, 5);
        expect(at(poseModel(file, [{ clip: "gone", time: 1 }])[0].matrices)).toEqual([1, 5, 0]);
    });

    it("steps, eases and blends", async () => {
        const file = await spinner();
        expect(at(poseModel(file, [{ clip: "step", time: 1.9 }])[0].matrices)[0]).toBe(1);
        expect(at(poseModel(file, [{ clip: "ease", time: 1 }])[0].matrices)[0]).toBeCloseTo(3, 5);
        expect(at(poseModel(file, [{ clip: "ease", time: 0.5 }])[0].matrices)[0]).toBeCloseTo(1 + 4 * 0.15625, 5);
        // Half a clip is halfway from the rest pose, two of them are their mean.
        expect(at(poseModel(file, [{ clip: "ease", time: 1, weight: 0.5 }])[0].matrices)[0]).toBeCloseTo(2, 5);
        expect(at(poseModel(file, [{ clip: "ease", time: 1, weight: 1 }, { clip: "step", time: 1, weight: 1 }])[0].matrices)[0]).toBeCloseTo(2, 5);
    });

    it("moves a skin's joints, and says what box they fill", async () => {
        const g = new Glb();
        const joints = Uint8Array.from([0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0]), weights = Float32Array.from([1, 0, 0, 0, 1, 0, 0, 0, 2, 0, 0, 0]);
        const mesh = g.mesh({ attributes: { POSITION: position(g), JOINTS_0: g.acc(joints, "VEC4"), WEIGHTS_0: g.acc(weights, "VEC4") } });
        const tip = g.node({ translation: [0, 1, 0], rotation: quarter }, false);
        const root = g.node({ children: [tip] });
        const inverse = Float32Array.from({ length: 32 }, (_, i) => +(i % 16 % 5 === 0));
        inverse[16 + 13] = -1;
        g.json.skins = [{ joints: [root, tip], inverseBindMatrices: g.acc(inverse, "MAT4") }];
        // A skinned mesh's own node doesn't move it.
        g.node({ mesh, skin: 0, translation: [100, 0, 0] });
        const file = await read(g);
        const [part] = poseModel(file);
        expect(at(part.matrices)).toEqual([0, 0, 0]);
        expect([...file.meshes[0].primitives[0].geometry.skin!.weights.subarray(8)]).toEqual([1, 0, 0, 0]);
        // Joint 1 turns a quarter about (0, 1, 0): its rows.
        expect([...part.joints!.subarray(12)].map((v) => Math.round(v * 1e5) / 1e5 + 0)).toEqual([0, -1, 0, 1, 1, 0, 0, 1, 0, 0, 1, 0]);
        // The first two vertices stay on joint 0, the third turns onto where it was.
        expect([...part.bounds!].map((v) => Math.round(v * 1e5) / 1e5 + 0)).toEqual([0, 0, 0, 1, 1, 0]);
    });

    it("gives morph weights, copies and replaced materials", async () => {
        const g = new Glb();
        const p = position(g), red = Mat.lit({ fill: "#f00" });
        g.json.materials = [{ name: "skin" }];
        g.json.meshes.push({ name: "face", weights: [0.25], primitives: [{ attributes: { POSITION: p }, targets: [{ POSITION: p }, { POSITION: p }], material: 0 }] });
        g.node({ name: "head", mesh: 0 });
        g.node({ mesh: g.mesh({ attributes: { POSITION: p } }), translation: [0, 1, 0], extensions: { EXT_mesh_gpu_instancing: { attributes: { TRANSLATION: g.acc(Float32Array.of(0, 0, 0, 2, 0, 0), "VEC3") } } } });
        const file = await read(g);
        const [face, copies] = poseModel(file);
        expect(face.weights).toEqual([0.25, 0]);
        expect([at(copies.matrices, 0), at(copies.matrices, 1)]).toEqual([[0, 1, 0], [2, 1, 0]]);
        for (const name of ["head", "face", "skin"]) expect(poseModel(file, [], { [name]: red })[0].material).toBe(red);
        expect(poseModel(file, [], { toString: red })[0].material).not.toBe(red);
    });

    it("hands out geometry by name, primitives joined", async () => {
        const g = new Glb();
        const p = position(g);
        g.json.meshes.push({ name: "pair", primitives: [{ attributes: { POSITION: p } }, { attributes: { POSITION: p }, indices: g.acc(Uint8Array.of(2, 1, 0), "SCALAR") }] });
        g.node({ name: "both", mesh: 0 });
        const file = await read(g);
        const joined = modelGeometry(file, "both")!;
        expect(list(joined.index!)).toEqual([0, 1, 2, 5, 4, 3]);
        expect(joined.normal).toBeUndefined();
        expect(modelGeometry(file, undefined)).not.toBeNull();
        expect(modelGeometry(file, "both")).toBe(joined);
        expect(modelGeometry(file, "nobody")).toBeNull();
    });
});

describe("a model in a scene", () => {
    it("is sent once, and posed again each frame", async () => {
        const g = new Glb();
        g.node({ mesh: g.mesh({ attributes: { POSITION: g.acc(new Float32Array(3000), "VEC3") } }) });
        const file = await read(g);
        const table = new GeometryTable();
        const scene = () => new Scene3D().draw(new Graphics3D().model({ src: "m.glb" }));
        const host = { model: () => file };
        const first = encodeScene3D(scene(), undefined, undefined, table, undefined, host);
        const again = encodeScene3D(scene(), undefined, undefined, table, undefined, host);
        expect(first.length).toBeGreaterThan(3000);
        expect(again.length).toBeLessThan(300);
    });

    it("says when its file isn't there, and what of it isn't drawn", async () => {
        const report = { unsupported: new Set<string>() };
        encodeScene3D(new Scene3D().draw(new Graphics3D().model({ src: "gone.glb" })), report);
        expect([...report.unsupported]).toEqual(["model-not-loaded"]);
    });
});

describe("withClusters", () => {
    const kept = (words: Uint32Array) => ({ key: `k${words[2]}`, list: Uint32Array.from([7, words[2]!]) });

    it("saves each mesh's in the file, which is the same otherwise, and once", async () => {
        const g = new Glb();
        const at = { POSITION: position(g), NORMAL: position(g) };
        g.node({ mesh: g.mesh({ attributes: at }, { attributes: { POSITION: at.POSITION } }, { attributes: at }) });
        g.json.extensions = { OTHER: 1 };
        const file = g.file();
        let asked = 0;
        const saved = await withClusters(file, (words) => { asked++; return kept(words); });
        expect(asked).toBe(2);
        expect(saved.length % 4).toBe(0);
        const { clusters, ...rest } = await readGltf(saved, source), was = await readGltf(file, source);
        expect(clusters).toEqual([{ key: "k3", list: Uint32Array.from([7, 3]) }]);
        expect(rest.meshes.flatMap((m) => m.primitives).every((p) => p.geometry.prepared)).toBe(true);
        for (const { geometry } of rest.meshes.flatMap((m) => m.primitives)) delete geometry.prepared;
        expect(rest).toEqual(was);
        expect(new TextDecoder().decode(saved)).toContain('"OTHER":1');
        expect(await withClusters(saved, kept)).toBe(saved);
        expect(await withClusters(file, () => null)).toBe(file);
        const had: string[][] = [];
        await withClusters(saved, (_, of) => { had.push(of); return null; });
        expect(had).toEqual([["k3"], ["k3"]]);
    });

    it("makes those of another version anew, in their place", async () => {
        const g = new Glb(), attributes = { POSITION: position(g), NORMAL: position(g) };
        g.node({ mesh: g.mesh({ attributes }) });
        const saved = await withClusters(g.file(), kept);
        const versioned = (to: string) => {
            const old = saved.slice(), at = new TextDecoder("latin1").decode(saved).indexOf('"version":5,"meshes"');
            expect(at).toBeGreaterThan(0);
            old.set(new TextEncoder().encode(to), at);
            return old;
        };
        for (const old of [versioned('"version":4,'), versioned('            ')]) {
            const { clusters, meshes } = await readGltf(old, source);
            expect(clusters).toBeUndefined();
            expect(meshes[0]!.primitives[0]!.geometry.prepared).toBe(true);
            expect(await withClusters(old, kept)).toEqual(saved);
            expect(await withClusters(old, () => null)).toBe(old);
        }
    });

    it("leaves a file alone whose data is elsewhere", async () => {
        const file = new TextEncoder().encode(JSON.stringify({ asset: { version: "2.0" }, buffers: [{ uri: "a.bin", byteLength: 4 }] }));
        expect(await withClusters(file, kept)).toBe(file);
    });
});
