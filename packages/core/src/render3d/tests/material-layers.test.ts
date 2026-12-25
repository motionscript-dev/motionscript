import { describe, expect, it } from "vitest";
import { checkMaterialLayers3D, lerpMaterialLayers3D, MAX_MATERIAL_LAYERS, type MaterialLayer3D, wearWidths3D } from "@/render3d/material-layers";
import { Graphics3D, resolveMaterialShorthand3D } from "@/render3d/graphics3d";
import { forEachTexture3D } from "@/render3d/walk";
import { parseColor } from "@/attributes/shape/fill/color/parser";

const dirt: MaterialLayer3D = {
    name: "Dirt", where: "bottom", pattern: "noise", strength: 0.8,
    changes: [{ slot: "color", color: "#3b2a1a", amount: 0.7 }, { slot: "roughness", amount: 0.6 }],
};
const wear: MaterialLayer3D = {
    name: "Wear", where: "rim", pattern: "picture", picture: "/scratches.png",
    changes: [{ slot: "color", color: "#c0c0c8" }, { slot: "metal" }],
};

describe("checkMaterialLayers3D", () => {
    it("resolves defaults and returns the layers bottom first", () => {
        const { layers, issues } = checkMaterialLayers3D([wear, dirt, { changes: [{ slot: "roughness" }] }]);
        expect(issues).toEqual([]);
        expect(layers.map((l) => l.where)).toEqual(["all", "bottom", "rim"]);
        expect(layers[0]).toEqual({ strength: 1, where: "all", spread: 0.5, width: 0, softness: 0, height: 0, pattern: "even", scale: 4, seed: 0, roughness: 1, metal: 0, to: { roughness: 1, metal: 1 } });
        expect(layers[1].color).toEqual({ color: parseColor("#3b2a1a"), amount: 0.7 });
        expect(layers[2]).toMatchObject({ pattern: "picture", picture: "/scratches.png", scale: 1, metal: 1, roughness: 0 });
    });

    it(`draws at most ${MAX_MATERIAL_LAYERS} layers, keeping the topmost`, () => {
        const many = Array.from({ length: 11 }, (_, i) => ({ name: `L${i}`, changes: [{ slot: "roughness", amount: i / 10 }] }) as MaterialLayer3D);
        const { layers, issues } = checkMaterialLayers3D(many);
        expect(layers).toHaveLength(MAX_MATERIAL_LAYERS);
        expect(layers[layers.length - 1].roughness).toBe(0);
        expect(layers[0].roughness).toBeCloseTo(0.7);
        expect(issues).toEqual(["A material takes at most 8 layers; 3 at the bottom of its 11 are not drawn."]);
    });

    it("changes each slot once, and a colour only on a colour change", () => {
        const { layers, issues } = checkMaterialLayers3D([{
            name: "Twice",
            changes: [
                { slot: "roughness", amount: 0.2 },
                { slot: "roughness", amount: 0.9 },
                { slot: "metal", color: "#fff" } as never,
                { slot: "color" } as never,
            ],
        }]);
        expect(layers).toEqual([expect.objectContaining({ roughness: 0.2, metal: 1 })]);
        expect(layers[0].color).toBeUndefined();
        expect(issues).toEqual([
            'Layer 1 ("Twice"), change 2 changes roughness again: a layer changes each slot once, so only the first is drawn.',
            'Layer 1 ("Twice"), change 3 changes metal, which takes no colour; the colour is ignored.',
            'Layer 1 ("Twice"), change 4 changes color with no colour; it is not drawn.',
        ]);
    });

    it("leaves out a layer it can't draw and says why", () => {
        const { layers, issues } = checkMaterialLayers3D([
            { where: "crevices", changes: [{ slot: "roughness" }] },
            { where: "side", changes: [{ slot: "roughness" }] },
            { pattern: "stripes", changes: [{ slot: "roughness" }] },
            { pattern: "picture", changes: [{ slot: "roughness" }] },
            { pattern: "picture", picture: { noise: "fbm" }, changes: [{ slot: "roughness" }] },
            { changes: [{ slot: "relief", amount: 1 }] },
            { name: "Empty" },
            { hidden: true, where: "nowhere", changes: [] },
        ] as never);
        expect(layers).toEqual([]);
        expect(issues).toEqual([
            'Layer 1 has where "crevices", not one of all, rim, facing, bottom, top, edges, creases; it is not drawn.',
            'Layer 2 has where "side", not one of all, rim, facing, bottom, top, edges, creases; it is not drawn.',
            'Layer 3 has pattern "stripes", not one of even, noise, picture; it is not drawn.',
            'Layer 4 has pattern "picture" and no picture; it is not drawn.',
            'Layer 5 has a noise as its picture: use pattern "noise" instead; it is not drawn.',
            'Layer 6, change 1 has slot "relief", not one of color, roughness, metal; it is not drawn.',
            'Layer 7 ("Empty") has no `changes` list; it is not drawn.',
        ]);
        expect(checkMaterialLayers3D([
            { where: "constructor", changes: [{ slot: "metal" }] },
        ] as never).issues).toEqual([
            'Layer 1 has where "constructor", not one of all, rim, facing, bottom, top, edges, creases; it is not drawn.',
        ]);
    });

    it("knows every word of a worn layer, and the nearest right one of a wrong one", () => {
        const change = { slot: "roughness", to: 0.4, amount: 0.5 } as const;
        expect(checkMaterialLayers3D([{ where: "edges", width: 0.01, softness: 0.1, height: -0.001, changes: [change] }]).issues).toEqual([]);
        expect(checkMaterialLayers3D([{ where: "edges", widht: 0.01, changes: [change] }] as never).issues).toEqual(["Layer 1 has no `widht`: did you mean `width`?"]);
    });

    it("clamps numbers to their range", () => {
        const [l] = checkMaterialLayers3D([{ strength: 3, spread: -1, changes: [{ slot: "metal", amount: 2 }] }]).layers;
        expect([l.strength, l.spread, l.metal]).toEqual([1, 0, 1]);
    });
});

describe("edges, creases and top", () => {
    const on = (where: MaterialLayer3D["where"], more: Partial<MaterialLayer3D> = {}): MaterialLayer3D => ({ where, changes: [{ slot: "metal" }], ...more });
    const one = (l: MaterialLayer3D) => checkMaterialLayers3D([l]).layers[0];

    it("break up by themselves, in pieces as large as the width", () => {
        expect(one(on("edges"))).toMatchObject({ width: 0.02, softness: 0.05, height: 0, pattern: "noise", scale: 50 });
        expect(one(on("creases", { width: 0.1 }))).toMatchObject({ width: 0.1, softness: 0.6, pattern: "noise", scale: 10 });
        expect(one(on("top"))).toMatchObject({ width: 0, softness: 0.3, pattern: "noise", scale: 4 });
        expect(one(on("edges", { pattern: "even", scale: 3, height: -0.001 }))).toMatchObject({ pattern: "even", scale: 3, height: -0.001 });
    });

    it("say what they don't take, and draw nothing on an edge without a width", () => {
        expect(checkMaterialLayers3D([on("rim", { width: 0.1, height: 1 }), on("top", { width: 0.1 })]).issues).toEqual([
            'Layer 1 has `width`, which only "edges" and "creases" take; it is ignored.',
            'Layer 1 has `height`, which only "top", "edges" and "creases" take; it is ignored.',
            'Layer 2 has `width`, which only "edges" and "creases" take; it is ignored.',
        ]);
        expect(checkMaterialLayers3D([on("edges", { width: 0 })])).toEqual({ layers: [], issues: [] });
    });

    it("are measured as far as the widest layer that is drawn reaches, and not at all without one", () => {
        expect(wearWidths3D({ layers: [on("edges", { width: 0.01 }), on("edges", { width: 0.03 })] }, { layers: [on("creases")] })).toEqual({ edges: 0.03, creases: 0.02 });
        for (const none of [undefined, "#fff", {}, { layers: "edges" }, { layers: [null] }, { layers: [on("top"), on("rim")] }, { layers: [on("edges", { hidden: true })] }, { layers: [on("edges", { width: 0 })] }]) {
            expect(wearWidths3D(none)).toBeNull();
        }
    });

    it("tween, and the size of the pieces follows the width unless given", () => {
        const mid = lerpMaterialLayers3D([on("edges", { width: 0.01 })], [on("edges", { width: 0.03, height: -0.002 })], 0.5)!;
        expect(mid[0]).toMatchObject({ width: expect.closeTo(0.02), height: -0.001, softness: 0.05 });
        expect(one(mid[0]).scale).toBeCloseTo(50);
        const to = (v?: number): MaterialLayer3D => ({ changes: [{ slot: "roughness", to: v }] });
        expect(lerpMaterialLayers3D([to(0.2)], [to()], 0.5)![0].changes[0]).toMatchObject({ to: expect.closeTo(0.6) });
    });
});

describe("lerpMaterialLayers3D", () => {
    it("blends the numbers and colours of matching layers", () => {
        const from = [{ ...dirt, strength: 0, changes: [{ slot: "color", color: "#000000", amount: 0 }, { slot: "roughness", amount: 0 }] }] as MaterialLayer3D[];
        const [mid] = lerpMaterialLayers3D(from, [{ ...dirt, changes: [{ slot: "color", color: "#ffffff", amount: 1 }, { slot: "roughness", amount: 1 }] }], 0.5)!;
        expect(mid.strength).toBeCloseTo(0.4);
        expect(mid.changes[0]).toEqual({ slot: "color", amount: 0.5, color: [0.5, 0.5, 0.5, 1] });
        expect(mid.changes[1]).toEqual({ slot: "roughness", amount: 0.5 });
    });

    it("fades a layer in from nothing and switches a changed shape at the end", () => {
        const [fading] = lerpMaterialLayers3D(undefined, [dirt], 0.25)!;
        expect(fading.strength).toBeCloseTo(0.2);
        expect(lerpMaterialLayers3D([dirt], [wear], 0.5)).toEqual([dirt]);
        expect(lerpMaterialLayers3D([dirt], [wear], 1)).toEqual([wear]);
    });

    it("keeps what is no layer as it is, for the check to tell of", () => {
        for (const odd of [{ fill: "white" }, null, "wear", { changes: [null] }, { changes: "color" }]) {
            const wrong = [odd] as unknown as MaterialLayer3D[];
            for (const [a, b] of [[wrong, [dirt]], [[dirt], wrong], [wrong, [...wrong]], [undefined, wrong]] as const) {
                const mid = lerpMaterialLayers3D(a, b, 0.5);
                expect(() => checkMaterialLayers3D(mid)).not.toThrow();
            }
        }
        expect(lerpMaterialLayers3D("wear" as never, [dirt], 0.5)).toBe("wear");
    });
});

describe("the material shorthand", () => {
    it("carries layers onto the material it builds", () => {
        expect(resolveMaterialShorthand3D({ fill: "#808080", roughness: 0.3, material: { layers: [dirt] } })).toMatchObject({ type: "lit", roughness: 0.3, layers: [dirt] });
    });
});

describe("asset discovery", () => {
    it("loads a layer's picture, hidden or not", () => {
        const seen: unknown[] = [];
        const g3 = new Graphics3D().sphere({ radius: 1, material: { layers: [wear, { ...wear, hidden: true, picture: "/smudges.png" }, dirt] } });
        forEachTexture3D(g3, (t) => seen.push(t));
        expect(seen).toEqual(["/scratches.png", "/smudges.png"]);
    });
});
