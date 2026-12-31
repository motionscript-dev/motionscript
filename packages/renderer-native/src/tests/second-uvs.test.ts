import { describe, expect, it } from "vitest";
import { Graphics3D, Mat, Post, Scene3D } from "@motionscript/core";
import { adapter, lab, model, most, picture as texels, type Loaded } from "./lab.js";

/** The pictures of a glTF file that lie by its second texture coordinates. */

const N = 128;
/** Spots in every corner that differ, so that no turn or flip of it is itself. */
const spots: Loaded = { width: 32, height: 32, bytes: new Uint8Array(0), bitmap: { width: 32, height: 32, data: Uint8Array.from({ length: 4096 }, (_, i) => {
    const x = (i >> 2) % 32, y = i >> 7, c = i % 4;
    return c === 3 ? 255 : 60 + (x < 12 && y < 20 ? 150 : 0) + (x > 20 && y > 24 && c !== 1 ? 90 : 0);
}) } };
const even = (r: number, g: number, b: number): Loaded => ({ width: 4, height: 4, bytes: new Uint8Array(0), bitmap: { width: 4, height: 4, data: Uint8Array.from({ length: 64 }, (_, i) => [r, g, b, 255][i % 4]!) } });
const PICTURES: Record<string, Loaded> = { spots, level: even(128, 128, 255), white: even(255, 255, 255) };

const FIRST = [0, 1, 1, 1, 1, 0, 0, 0], SECOND = [0.1, 0.9, 0.7, 0.8, 0.8, 0.2, 0.2, 0.1];
const TRANSFORM = { offset: [0.2, 0.1], scale: [1.5, 0.8], rotation: 0.4 };
/** As Khronos' own viewer has it: scaled, then turned, then moved. */
const moved = (uv: number[]) => uv.map((_, i) => {
    const u = uv[i & ~1]! * 1.5, v = uv[i | 1]! * 0.8, [c, s] = [Math.cos(0.4), Math.sin(0.4)];
    return i % 2 ? 0.1 - s * u + c * v : 0.2 + c * u + s * v;
});
const data = (view: ArrayBufferView) => Buffer.from(view.buffer).toString("base64");

/** A board 2 x 2 m of `material`, which names pictures by their names. */
function board(material: (picture: (name: string, texCoord?: number, transform?: object) => object) => object, { uvs = [FIRST, SECOND], colors }: { uvs?: number[][]; colors?: number[] } = {}) {
    const names = Object.keys(PICTURES);
    const arrays: [string, number[], string][] = [["POSITION", [-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], "VEC3"], ["NORMAL", [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1], "VEC3"], ...uvs.map((uv, i): [string, number[], string] => [`TEXCOORD_${i}`, uv, "VEC2"]), ...(colors ? [["COLOR_0", colors, "VEC3"] as [string, number[], string]] : [])];
    return model({
        asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
        images: names.map((name) => ({ uri: "data:;base64,", mimeType: name })), textures: names.map((_, source) => ({ source })),
        materials: [material((name, texCoord = 0, transform) => ({ index: names.indexOf(name), texCoord, ...(transform && { extensions: { KHR_texture_transform: transform } }) }))],
        meshes: [{ primitives: [{ attributes: Object.fromEntries(arrays.map(([name], i) => [name, i])), indices: arrays.length, material: 0 }] }],
        accessors: [...arrays.map(([, , type], i) => ({ bufferView: i, componentType: 5126, count: 4, type })), { bufferView: arrays.length, componentType: 5123, count: 6, type: "SCALAR" }],
        bufferViews: [...arrays.map(([, values], i) => ({ buffer: i, byteLength: values.length * 4 })), { buffer: arrays.length, byteLength: 12 }],
        buffers: [...arrays.map(([, values]) => ({ byteLength: values.length * 4, uri: `data:;base64,${data(Float32Array.from(values))}` })), { byteLength: 12, uri: `data:;base64,${data(Uint16Array.of(0, 1, 2, 0, 2, 3))}` }],
    });
}

const MAPS: Record<string, (at: object) => object> = {
    colour: (at) => ({ pbrMetallicRoughness: { baseColorTexture: at, metallicFactor: 0 } }),
    "roughness and metalness": (at) => ({ pbrMetallicRoughness: { metallicRoughnessTexture: at } }),
    occlusion: (at) => ({ pbrMetallicRoughness: { metallicFactor: 0 }, occlusionTexture: at }),
    emission: (at) => ({ pbrMetallicRoughness: { baseColorFactor: [0, 0, 0, 1], metallicFactor: 0 }, emissiveFactor: [1, 1, 1], emissiveTexture: at }),
};

describe.skipIf(!adapter)("a second set of texture coordinates", { timeout: 60_000 }, () => {
    const drawn = async (file: unknown) => {
        const one = lab(N);
        for (const [name, picture] of Object.entries(PICTURES)) one.images.set(name, picture);
        const px = await one.draw(new Scene3D().perspective({ position: [0.6, 0.5, 3], target: [0, 0, 0], fov: 45 }).tone({ mapping: null }).environment({ type: "studio" })
            .light({ type: "ambient", intensity: 0.5 }).light({ type: "sun", intensity: 0.5, orbit: 10, elevation: 30 }).draw(new Graphics3D().model({ src: "board.glb" })), {}, file);
        one.free();
        return px;
    };

    for (const [name, map] of Object.entries(MAPS)) for (const transform of [undefined, TRANSFORM]) {
        it(`places the ${name} that names it${transform ? ", moved by the file" : ""}`, async () => {
            // A level normal map on the first set changes nothing, but keeps the mesh's own coordinates for itself.
            const beside = await drawn(await board((picture) => ({ ...map(picture("spots", 1, transform)), normalTexture: picture("level") })));
            const alone = await drawn(await board((picture) => ({ ...map(picture("spots")), normalTexture: picture("level") }), { uvs: [transform ? moved(SECOND) : SECOND] }));
            const first = await drawn(await board((picture) => ({ ...map(picture("spots")), normalTexture: picture("level") })));
            expect(most(beside, alone)).toBeLessThanOrEqual(2);
            expect(most(beside, first)).toBeGreaterThan(20);
        });
    }

    it("places an occlusion beside a roughness of the first set, of one picture or two", async () => {
        const both = (occlusion: string, uvs?: number[][]) => board((picture) => ({ pbrMetallicRoughness: { baseColorTexture: picture("white"), metallicRoughnessTexture: picture("spots") }, occlusionTexture: picture(occlusion, uvs ? 0 : 1) }), { uvs });
        const one = await drawn(await both("spots")), none = await drawn(await both("white")), first = await drawn(await both("spots", [FIRST]));
        expect(most(one, none)).toBeGreaterThan(20);
        expect(most(one, first)).toBeGreaterThan(20);
        // Where the second set is the first again, it is the picture of one set.
        const same = await drawn(await board((picture) => ({ pbrMetallicRoughness: { baseColorTexture: picture("white"), metallicRoughnessTexture: picture("spots") }, occlusionTexture: picture("spots", 1) }), { uvs: [FIRST, FIRST] }));
        expect(most(same, first)).toBeLessThanOrEqual(1);
    });

    it("goes with relief by pixels, where the picture lies beside the mesh's own", async () => {
        const height = texels(32, (x, y) => { const v = Math.round(127.5 + 60 * (Math.sin((x / 16) * Math.PI) + Math.sin((y / 16) * Math.PI))); return [v, v, v]; });
        const sunk = async (file: Promise<unknown>, by?: "pixels") => {
            const made = await file as { materials: { material: { maps?: object; relief?: object } }[] };
            const { material } = made.materials[0]!;
            Object.assign(material, { maps: { ...material.maps, height }, relief: by && { height: 0.25, by } });
            return drawn(made);
        };
        for (const [name, map] of Object.entries(MAPS)) {
            // On the first set its heights lie by the same coordinates in both files.
            const beside = () => board((picture) => ({ ...map(picture("spots", 1)), normalTexture: picture("level") }), { uvs: [FIRST, FIRST] });
            const alone = () => board((picture) => ({ ...map(picture("spots")), normalTexture: picture("level") }));
            const [seen, same, flat] = [await sunk(beside(), "pixels"), await sunk(alone(), "pixels"), await sunk(beside())];
            expect(most(seen, same), name).toBeLessThanOrEqual(3);
            expect(most(seen, flat), name).toBeGreaterThan(20);
        }
    });

    it("leaves the mesh's colours", async () => {
        const colors = [1, 0.2, 0.05, 0.1, 0.9, 0.3, 0.02, 0.4, 1, 0.5, 0.5, 0.5];
        const file = (set: number) => board((picture) => ({ pbrMetallicRoughness: { baseColorTexture: picture("white"), metallicFactor: 0 }, occlusionTexture: picture("spots", set) }), { uvs: [FIRST, FIRST], colors });
        const [beside, first] = [await drawn(await file(1)), await drawn(await file(0))];
        expect(most(beside, first)).toBeLessThanOrEqual(2);
        expect(most(beside, await drawn(await board((picture) => ({ pbrMetallicRoughness: { baseColorTexture: picture("white"), metallicFactor: 0 } }))))).toBeGreaterThan(40);
    });

    it("shows in a mirror, and to a script's own rays, with the mesh's colours", async () => {
        const colors = [1, 0.2, 0.05, 0.1, 0.9, 0.3, 0.02, 0.4, 1, 0.5, 0.5, 0.5];
        const seen = async (file: unknown, behind: Graphics3D) => {
            const one = lab(N);
            for (const [name, picture] of Object.entries(PICTURES)) one.images.set(name, picture);
            // The board is behind the camera, turned to the wall ahead.
            const px = await one.draw(new Scene3D().perspective({ position: [0, 0, 0.5], target: [0, 0, -2], fov: 60 }).tone({ mapping: null }).indirect(false).environment(null).light({ type: "ambient", intensity: 1 })
                .post([Post.ssr({ rays: true })]).draw(behind.model({ src: "board.glb", position: [0, 0, 1], rotation: [0, 180, 0] })), {}, file);
            expect(one.issues()).toEqual([]);
            one.free();
            return px;
        };
        const wall = (material: object) => new Graphics3D().box({ width: 6, height: 6, depth: 0.1, position: [0, 0, -2.05], material: material as never });
        const mirror = () => wall(Mat.lit({ fill: "#ffffff", metalness: 1, roughness: 0 }));
        const asks = () => wall(Mat.shader("fn shade(in: SurfaceIn) -> vec4f { return vec4f(trace(in.world, vec3f(0.0, 0.0, 1.0)).color, 1.0); }"));
        const file = (set: number, uvs: number[][], colors?: number[]) => board((picture) => MAPS.colour!(picture("spots", set)), { uvs, colors });
        const beside = await seen(await file(1, [FIRST, SECOND], colors), mirror());
        expect(most(beside, await seen(await file(0, [SECOND], colors), mirror()))).toBeLessThanOrEqual(2);
        expect(most(beside, await seen(await file(0, [FIRST], colors), mirror()))).toBeGreaterThan(20);
        expect(most(beside, await seen(await file(1, [FIRST, SECOND]), mirror()))).toBeGreaterThan(20);
        const asked = await seen(await file(1, [FIRST, SECOND], colors), asks());
        expect(most(asked, await seen(await file(0, [SECOND], colors), asks()))).toBeLessThanOrEqual(2);
        expect(most(asked, await seen(await file(1, [FIRST, SECOND]), asks()))).toBeGreaterThan(20);
    });
});
