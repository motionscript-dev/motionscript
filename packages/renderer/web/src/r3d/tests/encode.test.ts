import { describe, expect, it } from "vitest";
import { Env, Graphics3D, Mat, Post, Scene3D, Solid, type EnvironmentData3D, type Material3D, type MeshShorthand3D, type RenderIssue } from "@motionscript/core";

import { encodeScene3D, GeometryTable, type SceneHost, TextureTable, VERSION } from "../encode";
import { partMaterial, partNames, type SolidMesh } from "../solids";

const encode = (material: Material3D) =>
    encodeScene3D(new Scene3D().draw(new Graphics3D().box({ width: 1, material })));
const bits = (x: number) => new Uint32Array(new Float32Array([x]).buffer)[0];

describe("encodeScene3D", () => {
    it("writes polygonOffset as flag 2048 and two trailing material floats", () => {
        const plain = encode(Mat.basic({ color: "#fff" }));
        const offset = encode(Mat.basic({ color: "#fff", polygonOffset: true, polygonOffsetFactor: 1.25, polygonOffsetUnits: 3.5 }));
        expect(offset[1]).toBe(VERSION);
        expect(offset.length).toBe(plain.length);
        const diff = [...plain.keys()].filter((k) => plain[k] !== offset[k]);
        expect(diff).toHaveLength(3);
        expect(offset[diff[0]] - plain[diff[0]]).toBe(2048);
        expect(diff[2]).toBe(diff[1] + 1);
        expect([offset[diff[1]], offset[diff[2]]]).toEqual([bits(1.25), bits(3.5)]);
    });

    it("writes a mirror's strength and fade as two material floats", () => {
        const plain = encode(Mat.standard({ color: "#fff" }));
        const mirror = encode(Mat.standard({ color: "#fff", mirror: 0.75, mirrorFade: 2 }));
        expect(mirror.length).toBe(plain.length);
        const diff = [...plain.keys()].filter((k) => plain[k] !== mirror[k]);
        expect(diff).toEqual([diff[0], diff[0] + 1]);
        expect([mirror[diff[0]], mirror[diff[1]]]).toEqual([bits(0.75), bits(2)]);
    });

    it("writes screen-space reflections as post pass 5", () => {
        const draw = () => new Scene3D().draw(new Graphics3D().box({ width: 1 }));
        const plain = encodeScene3D(draw());
        const ssr = encodeScene3D(draw().post([Post.ssr({ strength: 0.5, reach: 6, thickness: 0.1 })]));
        expect(ssr.length).toBe(plain.length + 4);
        const at = [...ssr.keys()].find((k) => ssr[k] === 5 && ssr[k + 1] === bits(0.5));
        expect(at).toBeDefined();
        expect([...ssr.slice(at! + 2, at! + 4)]).toEqual([bits(6), bits(0.1)]);
    });
});

describe("material layers", () => {
    const words = (material: Material3D, report = { unsupported: new Set<string>() }) => {
        const textures = new TextureTable();
        return { words: encodeScene3D(new Scene3D().draw(new Graphics3D().box({ width: 1, material })), report, textures), textures, report };
    };

    it("cost a plain material one word", () => {
        const plain = encode(Mat.standard({ color: "#fff" }));
        const sheen = encode(Mat.physical({ color: "#fff", sheenColor: "#f0f", sheenRoughness: 0.5 }));
        // Past the flag both write: sheen colour (5), weight, roughness, anisotropy (2 + map 9), iridescence (4 + map 9),
        // displacement (map 9 + 2), four sources (5 each), sharpness, two noise colours (5 each).
        expect(sheen.length - plain.length).toBe(5 + 2 + 11 + 13 + 11 + 20 + 1 + 10);
        expect(encode(Mat.physical({ color: "#fff" })).length).toBe(plain.length);
    });

    it("are reported no more", () => {
        const { report } = words(Mat.physical({ sheenColor: "#fff", anisotropy: 0.5, iridescence: 1 }));
        expect([...report.unsupported]).toEqual([]);
    });

    it("draw noise without a texture, and say which slots can't read it", () => {
        const noise = { noise: "cells", scale: 3 } as const;
        const { textures, report } = words(Mat.standard({ map: noise, roughnessMap: noise, emissionMap: noise, metalnessMap: { src: "/m.png", projection: "triplanar" } }));
        expect(textures.pending.map((r) => r.texture)).toEqual([{ src: "/m.png", projection: "triplanar" }]);
        expect([...report.unsupported].sort()).toEqual(["texture:emissionMap-noise", "texture:metalnessMap-triplanar"]);
    });

    it("write each source's kind and the noise's settings", () => {
        const { words: w } = words(Mat.standard({ map: { noise: "ridged", scale: 2, octaves: 3, seed: 7, colors: ["#000", "#fff"] }, normalMap: { src: "/n.png", projection: "triplanar", triplanarSharpness: 8 } }));
        const f = new Float32Array(w.buffer, w.byteOffset, w.length);
        // The sources sit before the sharpness and the two colours, at the end of the material and the scene's tail.
        const at = [...w.keys()].find((i) => w[i] === 2 && f[i + 1] === 2 && f[i + 2] === 3 && f[i + 3] === 7 && f[i + 4] === 1);
        expect(at).toBeDefined();
        expect([w[at! + 5], w[at! + 10], w[at! + 15]]).toEqual([0, 1, 0]);
        expect(f[at! + 20]).toBe(8);
    });
});

describe("a solid", () => {
    const star = "M 0 1 L 0.26 0.36 L 0.95 0.31 L 0.43 -0.14 L 0.59 -0.81 L 0 -0.45 L -0.59 -0.81 L -0.43 -0.14 L -0.95 0.31 L -0.26 0.36 Z";
    const scene = (solid: Solid, o: MeshShorthand3D = {}) => new Scene3D().draw(new Graphics3D().shape(solid, { fill: "#fff", ...o }));
    const extruded = (depth: number) => scene(Solid.extrude({ path: star, depth }));
    const report = () => ({ unsupported: new Set<string>(), issues: [] as RenderIssue[] });
    const mesh = (): SolidMesh => ({ type: "buffer", solid: "k", position: new Float32Array(300), staticData: true, parts: [{ name: "lid", start: 0, count: 300 }] });

    it("is sent once as its numbers and drawn by reference while it stays the same", () => {
        const table = new GeometryTable();
        const first = encodeScene3D(extruded(0.4), undefined, undefined, table);
        const again = encodeScene3D(extruded(0.4), undefined, undefined, table);
        const deeper = encodeScene3D(extruded(0.8), undefined, undefined, table);
        expect(first.length).toBeLessThan(200);
        expect(first.length - again.length).toBeGreaterThan(20);
        expect(deeper.length).toBe(first.length);
    });

    it("of more than a plain shape is what the host made of it, once for every mesh of it", () => {
        const cut = () => Solid.box().subtract(Solid.sphere({ radius: 0.6 }));
        const made = mesh(), table = new GeometryTable();
        const asked: string[] = [];
        const host: SceneHost = { solid: (s) => { asked.push(s.key); return made; } };
        const two = () => new Scene3D().draw(new Graphics3D().shape(cut()).shape(cut()));
        const first = encodeScene3D(two(), undefined, undefined, table, undefined, host);
        const again = encodeScene3D(two(), undefined, undefined, table, undefined, host);
        expect(new Set(asked).size).toBe(1);
        expect(first.length - again.length).toBeGreaterThan(300);
        expect(first.length - again.length).toBeLessThan(400);
    });

    it("draws nothing, and says so, where no host can make it", () => {
        const into = report();
        encodeScene3D(scene(Solid.box().bevel(0.1)), into);
        expect([...into.unsupported]).toEqual(["solid"]);
    });

    it("gives a part what it says over the mesh's own material", () => {
        const base = Mat.physical({ color: "red", roughness: 0.2, clearcoat: 1 });
        expect(partMaterial(base, { roughness: 0.9 })).toEqual({ ...base, roughness: 0.9 });
        expect(partMaterial(base, { fill: "blue" })).toEqual({ ...base, color: "blue" });
        expect(partMaterial(Mat.standard({ map: "/wood.png" }), { fill: "blue" })).toEqual({ type: "standard", color: "blue" });
        expect(partMaterial(base, { unlit: true })).toMatchObject({ type: "basic", color: "red" });
    });

    it("takes parts for copies too, and says which are not there", () => {
        const draw = (parts?: object) => new Scene3D().draw(new Graphics3D().instances(Solid.box(), { type: "standard" }, [{}, {}], { parts: parts as never }));
        const into = { unsupported: new Set<string>(), issues: [] as RenderIssue[] };
        const plain = encodeScene3D(draw(), into), lime = encodeScene3D(draw({ top: { fill: "lime" } }), into);
        expect(lime.length).toBeGreaterThan(plain.length + 20);
        expect(into.issues).toEqual([]);
        encodeScene3D(draw({ lid: { fill: "lime" } }), into);
        expect(into.issues.map((i) => i.feature)).toEqual(["mesh:part:lid"]);
    });

    it("says how a shape keeps the name of a face, and prints no empty one", () => {
        const into = { unsupported: new Set<string>(), issues: [] as RenderIssue[] };
        const host = { solid: () => ({ type: "buffer" as const, solid: "k", position: new Float32Array(9), parts: [{ name: "", start: 0, count: 3 }] }) } as unknown as SceneHost;
        encodeScene3D(new Scene3D().draw(new Graphics3D().shape(Solid.box().bevel(0.1), { parts: { top: { fill: "red" } } })), into, undefined, undefined, undefined, host);
        expect(into.issues[0].message).toBe('`parts` names "top", but nothing on this mesh is called that. It has no named parts. A shape\'s faces lose their own names at the first step after it: name the face where the shape is made, as in `Solid.box({ faces: { top: "top" } })`.');
    });

    it("says nothing of a face that a shape lacks for a moment", () => {
        const into = { unsupported: new Set<string>(), issues: [] as RenderIssue[] };
        for (const sweep of [90, 359, 360]) encodeScene3D(new Scene3D().draw(new Graphics3D().shape(Solid.cylinder({ sweep }), { parts: { start: { fill: "red" } } })), into);
        expect(into.issues).toEqual([]);
    });

    it("says that a part its node was to have is gone", () => {
        const label = (name: string) => {
            const into = { unsupported: new Set<string>(), issues: [] as RenderIssue[] };
            const scene = new Scene3D();
            scene.begin({ id: "house" } as never);
            scene.draw(new Graphics3D().shape(Solid.box()));
            scene.begin({ id: "note" } as never);
            scene.draw(new Graphics3D().plane().about(name));
            scene.end();
            scene.end();
            encodeScene3D(scene, into);
            return into.issues;
        };
        expect(label("top")).toEqual([]);
        expect(label("chimney")).toEqual([{
            kind: "missing", feature: "part:chimney", nodeId: "note",
            message: '`part` is "chimney", but nothing the node around it draws is called that. It has "right", "left", "top", "bottom", "front", "back".',
        }]);
    });

    it("names the node of a geometry there is none of, and what to write instead", () => {
        const into = { unsupported: new Set<string>(), issues: [] as RenderIssue[] };
        const old = { type: "box", width: 2 } as never;
        const scene = new Scene3D();
        scene.begin({ id: "crate" } as never);
        scene.draw(new Graphics3D().shape(old));
        scene.end();
        encodeScene3D(scene, into);
        expect([...into.unsupported]).toEqual([]);
        expect(into.issues).toEqual([{
            kind: "data", feature: "3d:geometry:box", nodeId: "crate",
            message: 'Nothing is drawn for a geometry of type "box", as there is none. Write `Solid.box(…)` in code, or `{ "type": "solid", "v": 1, "root": "a", "nodes": { "a": { "op": "box", … } } }` in a document.',
        }]);
    });

    it("knows the names of its parts, and says which there are for one it doesn't", () => {
        expect(partNames(Solid.box({ part: "wall", faces: { top: "roof" } }))).toEqual(["wall", "roof"]);
        const into = report();
        encodeScene3D(scene(Solid.box(), { parts: { top: { fill: "red" }, lid: { fill: "blue" } } }), into);
        expect(into.issues).toMatchObject([{ kind: "missing", feature: "mesh:part:lid", message: expect.stringContaining('"right", "left", "top", "bottom", "front", "back"') }]);
    });
});

describe("environments", () => {
    const report = () => ({ unsupported: new Set<string>(), issues: [] as RenderIssue[] });
    const encoded = (environment: EnvironmentData3D, host?: SceneHost, into = report()) =>
        [...encodeScene3D(new Scene3D().environment(environment), into, new TextureTable(), new GeometryTable(), undefined, host)];
    const sky = { id: 7 }, sun = { direction: [0, 1, 0], color: [3, 2, 1] } as const;

    it("write a panorama's id, and the sun taken out of it", () => {
        const plain = encoded(Env.image("/sky.hdr"), { panorama: () => sky }), sunny = encoded(Env.image("/sky.hdr", { sun: true }), { panorama: () => ({ ...sky, sun }) });
        const at = plain.findIndex((v, i) => v !== sunny[i]);
        expect(plain.slice(at - 1, at + 1)).toEqual([7, 0]);
        expect(sunny.slice(at - 1, at + 7)).toEqual([7, 1, ...[0, 1, 0, 3, 2, 1].map(bits)]);
        expect(sunny.slice(at + 7)).toEqual(plain.slice(at + 1));
    });

    it("say a sky has no sun, and light with it as it is", () => {
        const into = report();
        expect(encoded(Env.image("/grey.hdr", { sun: true }), { panorama: () => sky }, into)).toEqual(encoded(Env.image("/grey.hdr"), { panorama: () => sky }));
        expect(into.issues).toMatchObject([{ kind: "missing", feature: "environment:sun:/grey.hdr", message: expect.stringContaining("no clear sun") }]);
    });

    it("leave out a picture that isn't there, and say so", () => {
        const into = report();
        expect(encoded(Env.image("/sky.hdr"), undefined, into)).toEqual(encoded({}));
        expect([...into.unsupported]).toEqual(["environment:/sky.hdr"]);
    });

    it("write both of two that give way to one another, each with its share", () => {
        const words = encoded({ ...Env.studio(), blend: { from: Env.image("/sky.hdr", { intensity: 3 }), amount: 0.25 } }, { panorama: () => sky });
        const first = words.indexOf(bits(3));
        expect(words.slice(first - 2, first + 2)).toEqual([2, 1, bits(3), bits(0.75)]);
        expect(words).toContain(bits(0.25));
    });
});
