import { describe, expect, it } from "vitest";
import { Graphics3D, Mat, Scene3D, type Material3D } from "@motionscript/core";

import { encodeScene3D, TextureTable, type EncodeReport } from "../encode";

const PAINT = Mat.lit({ fill: "#e0533d", roughness: 0.3, metalness: 0.2 });
const words = (material: Material3D) => [...encodeScene3D(new Scene3D().draw(new Graphics3D().box({ width: 1, material })), { unsupported: new Set() }, new TextureTable())];

describe("a material without layers", () => {
    it("encodes the same with an empty or fully hidden stack", () => {
        const hidden: Material3D = { ...PAINT, layers: [{ hidden: true, changes: [{ slot: "roughness", amount: 1 }] }] };
        expect(words({ ...PAINT, layers: [] })).toEqual(words(PAINT));
        expect(words(hidden)).toEqual(words(PAINT));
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
        const plain = encode(PAINT).w;
        const { w, f, textures } = encode({ ...PAINT, layers: [wear, dirt] } as Material3D);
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
        const { report } = encode({ ...PAINT, layers: [{ where: "crevices", changes: [{ slot: "roughness" }] }, dirt] } as Material3D);
        expect(report.issues).toEqual([{ kind: "missing", feature: "material:layers", message: 'Layer 1 has where "crevices", which the renderer does not draw yet; it is not drawn.' }]);
        const edges = encode({ ...PAINT, layers: [{ where: "edges", changes: [{ slot: "metal" }] }] } as unknown as Material3D);
        expect(edges.report.issues?.map((i) => i.message)).toEqual(['Layer 1 has where "edges": geometric edges are not drawn yet; use "rim" for the outline the camera sees edge-on; it is not drawn.']);
        const unlit = encode({ ...PAINT, shading: "unlit", layers: [dirt] } as Material3D);
        expect(unlit.report.issues).toMatchObject([{ feature: "material:shading", message: expect.stringContaining("draws no `layers`") }]);
        expect(unlit.w).toEqual(encode({ ...PAINT, shading: "unlit" } as Material3D).w);
    });
});
