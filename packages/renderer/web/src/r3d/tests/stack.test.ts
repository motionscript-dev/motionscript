import { describe, expect, it } from "vitest";
import { Graphics3D, Mat, Scene3D, type Material3D } from "@motionscript/core";

import { encodeScene3D, TextureTable, type EncodeReport } from "../encode";

/** Materials as 1.11 wrote them; the snapshot was recorded from 1.11.0's encoder, before material layers existed, but for the scene's own words ahead of its materials. */
const MATERIALS: Record<string, Material3D> = {
    standard: Mat.standard({ color: "#e0533d", roughness: 0.3, metalness: 0.2 }),
    standardMaps: Mat.standard({
        color: "#ffffff", map: "/albedo.png", normalMap: { src: "/n.png", repeat: [2, 2], wrapS: "repeat", wrapT: "repeat" },
        roughnessMap: { src: "/r.png", projection: "triplanar" }, metalnessMap: "/m.png", aoMap: "/ao.png", aoMapIntensity: 0.5,
    }),
    standardNoise: Mat.standard({ map: { noise: "cells", scale: 3, colors: ["#202020", "#f0f0f0"] }, roughnessMap: { noise: "fbm", seed: 2 } }),
    standardMirror: Mat.standard({ color: "#808080", mirror: 0.6, mirrorFade: 2 }),
    physical: Mat.physical({
        color: "#3a0a18", roughness: 0.9, clearcoat: 0.5, transmission: 0.2, ior: 1.4, sheenColor: "#ff9ab8", sheenRoughness: 0.35,
        iridescence: 1, anisotropy: 0.4, anisotropyRotation: 30,
    }),
    basic: Mat.basic({ color: "#00ff00", opacity: 0.5 }),
    toon: Mat.toon({ color: "#4060ff" }),
    phong: Mat.phong({ color: "#ffcc00", shininess: 60 }),
    lambert: Mat.lambert({ color: "#ccc" }),
};

const scene = (material: Material3D) =>
    new Scene3D()
        .light({ type: "directional", intensity: 2 }, { position: [3, 4, 5] })
        .draw(new Graphics3D().box({ width: 1, material }).sphere({ radius: 1, fill: "#e0533d", roughness: 0.4, metalness: 0.1 }));

/** The stream without its version word, which says which decoder reads it, as hex. */
function words(material: Material3D): string[] {
    const w = encodeScene3D(scene(material), { unsupported: new Set() }, new TextureTable());
    return [...w].map((v, i) => (i === 1 ? "version" : v.toString(16)));
}

describe("a material without layers", () => {
    it("encodes word for word as 1.11 did", async () => {
        const all = Object.fromEntries(Object.entries(MATERIALS).map(([k, m]) => [k, words(m)]));
        await expect(JSON.stringify(all, null, 1)).toMatchFileSnapshot("./__snapshots__/materials-1.11.json");
    });

    it("encodes the same with an empty or fully hidden stack", () => {
        for (const m of Object.values(MATERIALS)) {
            expect(words({ ...m, layers: [] } as Material3D)).toEqual(words(m));
        }
        const hidden = { ...MATERIALS.standard, layers: [{ hidden: true, changes: [{ slot: "roughness", amount: 1 }] }] } as Material3D;
        expect(words(hidden)).toEqual(words(MATERIALS.standard));
    });
});

describe("a material with layers", () => {
    const encode = (material: Material3D, report: EncodeReport = { unsupported: new Set(), issues: [] }) => {
        const textures = new TextureTable();
        const w = encodeScene3D(new Scene3D().draw(new Graphics3D().box({ width: 1, material })), report, textures);
        return { w, f: new Float32Array(w.buffer, w.byteOffset, w.length), textures, report };
    };
    const dirt = { where: "bottom", pattern: "noise", scale: 3, strength: 0.8, changes: [{ slot: "color", color: "#ff0000", amount: 0.5 }, { slot: "roughness", amount: 0.6 }] } as const;
    const wear = { where: "rim", pattern: "picture", picture: "/scratches.png", changes: [{ slot: "metal" }] } as const;

    it("sets the stack flag and appends the layers, bottom first", () => {
        const plain = encode(MATERIALS.standard).w;
        const { w, f, textures } = encode({ ...MATERIALS.standard, layers: [wear, dirt] } as Material3D);
        // count, then per layer: kinds, strength, spread, scale, seed, picture (9), colour (5), its amount, roughness, metal.
        expect(w.length - plain.length).toBe(1 + 2 * 22);
        const flag = [...plain.keys()].find((k) => plain[k] !== w[k])!;
        expect(w[flag] - plain[flag]).toBe(4096);
        // The stack sits at the end of the material, just before the box's transform word and the scene's tail.
        const start = [...w.keys()].find((k) => w[k] === 2 && w[k + 1] === (3 | (1 << 4)))!;
        expect(start).toBeGreaterThan(flag);
        expect([f[start + 2], f[start + 3], f[start + 4], f[start + 5]]).toEqual([Math.fround(0.8), 0.5, 3, 0]);
        // dirt's colour change and amounts
        expect([w[start + 15], f[start + 16], f[start + 20], f[start + 21], f[start + 22]]).toEqual([1, 1, 0.5, Math.fround(0.6), 0]);
        // wear: rim, a picture (repeating by default, read as data), metal
        const second = start + 1 + 22;
        expect(w[second]).toBe(1 | (2 << 4));
        expect([w[second + 5], w[second + 6], w[second + 13] & 15]).toEqual([1, textures.pending[0].id, 1 | (1 << 2)]);
        expect(textures.pending.map((r) => [r.texture, r.srgb])).toEqual([[{ src: "/scratches.png" }, false]]);
        expect([f[second + 20], f[second + 21]]).toEqual([0, 1]);
    });

    it("says what it leaves out, on lit materials and elsewhere", () => {
        const { report } = encode({ ...MATERIALS.standard, layers: [{ where: "crevices", changes: [{ slot: "roughness" }] }, dirt] } as Material3D);
        expect(report.issues).toEqual([{ kind: "missing", feature: "material:layers", message: 'Layer 1 has where "crevices", which the renderer does not draw yet; it is not drawn.' }]);
        const edges = encode({ ...MATERIALS.standard, layers: [{ where: "edges", changes: [{ slot: "metal" }] }] } as unknown as Material3D);
        expect(edges.report.issues?.map((i) => i.message)).toEqual(['Layer 1 has where "edges": geometric edges are not drawn yet; use "rim" for the outline the camera sees edge-on; it is not drawn.']);
        const basic = encode({ ...MATERIALS.basic, layers: [dirt] } as Material3D);
        expect([...basic.report.unsupported]).toEqual(["material:basic-layers"]);
        expect(basic.w).toEqual(encode(MATERIALS.basic).w);
    });
});
