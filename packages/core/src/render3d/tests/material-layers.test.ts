import { describe, expect, it } from "vitest";
import { Mask, type Mask3D } from "@/render3d/masks";
import { Mat } from "@/render3d/builders";
import { MAX_MATERIAL_LAYERS, type MaterialLayer3D } from "@/render3d/material-layers";
import { checkMaterialLayers3D, lerpMaterialLayers3D, onFolds3D, resolveLitMaterial3D } from "@/render3d/material-lit";
import { Graphics3D, resolveMaterialShorthand3D } from "@/render3d/graphics3d";
import { forEachTexture3D } from "@/render3d/walk";

const dirt: MaterialLayer3D = { name: "Dirt", mask: [Mask.bottom(), Mask.noise()], strength: 0.8, material: { fill: "#3b2a1a", roughness: 0.6 } };
const wear: MaterialLayer3D = { name: "Wear", mask: [Mask.rim(), Mask.picture("/scratches.png")], material: { fill: "#c0c0c8", metalness: 1 } };
const matt = { roughness: 1 };
const MOSS = "fn mask(in: SurfaceIn) -> f32 { return in.normal.y; }";
const NOT_A_MASK = 'not one of `Mask.rim`, `Mask.facing`, `Mask.bottom`, `Mask.top`, `Mask.edges`, `Mask.creases`, `Mask.noise`, `Mask.picture`, `Mask.shader`, in a document `{ type: "edges" }`';

describe("checkMaterialLayers3D", () => {
    it("resolves defaults and returns the layers bottom first", () => {
        const { layers, issues } = checkMaterialLayers3D([wear, dirt, { material: matt }]);
        expect(issues).toEqual([]);
        expect(layers.map((l) => l.where)).toEqual(["all", "bottom", "rim"]);
        const { states, material, ...rest } = layers[0];
        expect(rest).toEqual({ strength: 1, where: "all", spread: 0.5, width: 0, sized: 0, softness: 0, height: 0, pattern: "even", scale: 4, seed: 0, whole: false });
        expect(Object.entries(states).filter(([, on]) => on)).toEqual([["roughness", true]]);
        expect(material).toEqual(resolveLitMaterial3D(matt));
        expect(layers[1].material).toMatchObject({ roughness: 0.6, metalness: 0 });
        expect(layers[2]).toMatchObject({ pattern: "picture", picture: "/scratches.png", scale: 1, whole: true, material: { metalness: 1, roughness: 1 } });
    });

    it("is a whole material with a colour, and a mark on what lies below without one", () => {
        const one = (material: MaterialLayer3D["material"]) => checkMaterialLayers3D([{ material }]).layers[0];
        const stated = (material: MaterialLayer3D["material"]) => Object.entries(one(material).states).filter(([, on]) => on).map(([key]) => key);
        for (const material of [{ fill: "red" }, { maps: { color: "wood.png" } }]) expect([one(material).whole, stated(material).length]).toEqual([true, 10]);
        expect([one({ coat: {} }).whole, stated({ coat: {} })]).toEqual([false, ["coat"]]);
        expect(stated({ coat: { amount: 0 }, maps: { orm: "orm.png" } })).toEqual(["roughness", "metalness", "coat"]);
        expect(stated({ maps: { normal: "n.png" } })).toEqual([]);
    });

    it(`draws at most ${MAX_MATERIAL_LAYERS} layers, keeping the topmost`, () => {
        const many = Array.from({ length: MAX_MATERIAL_LAYERS + 3 }, (_, i): MaterialLayer3D => ({ name: `L${i}`, material: { roughness: i / 100 } }));
        const { layers, issues } = checkMaterialLayers3D(many);
        expect(layers).toHaveLength(MAX_MATERIAL_LAYERS);
        expect(layers[layers.length - 1].material.roughness).toBe(0);
        expect(layers[0].material.roughness).toBeCloseTo((MAX_MATERIAL_LAYERS - 1) / 100);
        expect(issues).toEqual(["A material takes at most 64 layers; 3 at the bottom of its 67 are not drawn."]);
    });

    it("leaves out a layer it can't draw and says why", () => {
        const { layers, issues } = checkMaterialLayers3D([
            { mask: { type: "crevices" }, material: matt },
            { mask: { type: "constructor" }, material: matt },
            { mask: "edges", material: matt },
            { mask: { type: "picture" }, material: matt },
            { mask: Mask.picture({ noise: "fbm" }), material: matt },
            { material: {} },
            { name: "Empty" },
            { hidden: true, mask: "nowhere" },
        ] as never);
        expect(layers).toEqual([]);
        expect(issues).toEqual([
            `Layer 1 has the mask {"type":"crevices"}, ${NOT_A_MASK}; it is not drawn.`,
            `Layer 2 has the mask {"type":"constructor"}, ${NOT_A_MASK}; it is not drawn.`,
            `Layer 3 has the mask "edges", ${NOT_A_MASK}; it is not drawn.`,
            "Layer 4 has a picture mask and no picture; it is not drawn.",
            "Layer 5 has a noise as its mask's picture: use `Mask.noise` instead; it is not drawn.",
            "Layer 6 has a `material` that states nothing: give it a `fill`, or what it changes of the material under it; it is not drawn.",
            'Layer 7 ("Empty") has no `material`, what it is made of, as `material: { fill: "#3b2a1a" }`; it is not drawn.',
        ]);
    });

    it("says where to write what a layer doesn't have", () => {
        const said = (layer: object) => checkMaterialLayers3D([layer]).issues;
        expect(said({ changes: [{ slot: "metal" }] })[0]).toContain("write `material: { fill, roughness, metalness }`");
        expect(said({ fill: "red", material: matt })).toEqual(["Layer 1 has no `fill`: it is what the layer is made of: write it in `material: { … }`."]);
        expect(said({ material: { ...matt, opacity: 0.5 } })).toEqual(["Layer 1, `material` has no `opacity`: write the layer's `strength`."]);
        expect(said({ material: { ...matt, mirror: {} } })[0]).toContain("the mesh's own");
        const { layers: [l], issues } = checkMaterialLayers3D([{ material: { fill: "red", maps: { normal: "n.png", height: "h.png" }, relief: { normal: 2, height: 0.1 } } }]);
        expect(issues).toHaveLength(2);
        expect([l.material.maps.height, l.material.relief]).toEqual([undefined, { normal: 2, occlusion: 1, height: 0, level: 0.5, by: "vertices" }]);
    });

    it("knows every word of a worn layer, and the nearest right one of a wrong one", () => {
        expect(checkMaterialLayers3D([{ mask: Mask.edges({ width: 0.01, softness: 0.1 }), height: -0.001, material: matt }]).issues).toEqual([]);
        expect(checkMaterialLayers3D([{ mask: { type: "edges", widht: 0.01 }, material: matt }] as never).issues).toEqual(['Layer 1 has a mask of type "edges" with `widht`: did you mean `width`?']);
        expect(checkMaterialLayers3D([{ where: "edges", material: matt }] as never).issues).toEqual([expect.stringMatching(/^Layer 1 has no `where`: it says where the layer is: write it in `mask`/)]);
    });

    it("clamps numbers to their range, leaves out what is no number, and says so", () => {
        const { layers: [l], issues } = checkMaterialLayers3D([{ strength: 3, mask: Mask.rim({ spread: -1 }), material: matt }]);
        expect([l.strength, l.spread]).toEqual([1, 0]);
        expect(issues).toEqual([
            "Layer 1 has strength 3, which goes from 0 to 1; it is drawn as 1.",
            "Layer 1 has spread -1, which goes from 0 to 1; it is drawn as 0.",
        ]);
        const odd = checkMaterialLayers3D([{ mask: { type: "edges", width: "2cm", softness: NaN }, material: matt }] as never);
        expect(odd.layers[0]).toMatchObject({ width: 0, sized: 1, softness: 0.05 });
        expect(odd.issues).toEqual([
            'Layer 1 has width "2cm", not a number of metres, as 0.02 for 2 cm; it is drawn as if it were left out.',
            "Layer 1 has softness NaN, not a number; it is drawn as if it were left out.",
        ]);
    });
});

describe("edges, creases and top", () => {
    const on = (mask: MaterialLayer3D["mask"], more: Partial<MaterialLayer3D> = {}): MaterialLayer3D => ({ mask, material: { metalness: 1 }, ...more });
    const one = (l: MaterialLayer3D) => checkMaterialLayers3D([l]).layers[0];

    it("break up by themselves, in pieces as large as the width, which suits the thing unless given", () => {
        expect(one(on(Mask.edges()))).toMatchObject({ width: 0, sized: 1, spread: 0.4, softness: 0.05, height: 0, pattern: "noise", scale: -1 });
        expect(one(on(Mask.creases({ width: 0.1 })))).toMatchObject({ width: 0.1, sized: 0, spread: 0.6, softness: 0.6, pattern: "noise", scale: -1 });
        expect(one(on(Mask.top()))).toMatchObject({ width: 0, softness: 0.3, pattern: "noise", scale: 4 });
        expect(one(on(Mask.edges({ noise: null }), { height: -0.001 }))).toMatchObject({ pattern: "even", height: -0.001 });
        expect(one(on(Mask.edges({ noise: { scale: 3, seed: 2 } })))).toMatchObject({ pattern: "noise", scale: 3, seed: 2 });
        expect(one(on([Mask.top(), Mask.picture("moss.png", { scale: 2 })]))).toMatchObject({ where: "top", pattern: "picture", picture: "moss.png", scale: 2, softness: 0.3 });
    });

    it("say what they don't take, and draw nothing on an edge without a width", () => {
        expect(checkMaterialLayers3D([on(null, { height: 1 })]).issues).toEqual(["Layer 1 has `height` and no `mask`, so it has no border to stand out at; it is ignored."]);
        for (const thin of [Mask.edges({ width: 0 }), [Mask.top(), Mask.edges({ width: 0 })]]) expect(checkMaterialLayers3D([on(thin)])).toEqual({ layers: [], places: [], issues: [] });
    });

    it("stand out with any mask", () => {
        for (const mask of [Mask.rim(), Mask.noise(), Mask.picture("a.png"), Mask.shader(MOSS)]) expect(checkMaterialLayers3D([on(mask, { height: 0.01 })])).toMatchObject({ layers: [{ height: 0.01 }], issues: [] });
    });

    it("are looked for where a layer that is drawn lies on them", () => {
        expect(onFolds3D({ layers: [on(Mask.top()), on(Mask.creases())] })).toBe(true);
        for (const none of [undefined, "#fff", {}, { layers: "edges" }, { layers: [null] }, { layers: [on(Mask.top()), on([Mask.rim(), Mask.shader(MOSS)])] }, { layers: [on(Mask.edges(), { hidden: true })] }, { layers: [on(Mask.edges({ width: 0 }))] }]) {
            expect(onFolds3D(none)).toBe(false);
        }
    });

    it("tween, and the size of the pieces follows the width unless given", () => {
        const mid = lerpMaterialLayers3D([on(Mask.edges({ width: 0.01 }))], [on(Mask.edges({ width: 0.03 }), { height: -0.002 })], 0.5)!;
        expect(mid[0]).toMatchObject({ mask: { width: expect.closeTo(0.02), softness: 0.05 }, height: -0.001 });
        expect(one(mid[0]).scale).toBe(-1);
        expect(one(lerpMaterialLayers3D([on(Mask.edges())], [on(Mask.edges({ width: 0.04 }))], 0.25)![0])).toMatchObject({ width: 0.01, sized: 0.75 });
        expect(one(lerpMaterialLayers3D([on(Mask.edges({ noise: { scale: 100 } }))], [on(Mask.edges({ width: 0.02 }))], 0.5)![0]).scale).toBeCloseTo(75);
    });
});

describe("many masks", () => {
    const of = (...mask: Mask3D[]) => checkMaterialLayers3D([{ mask, material: matt }]).layers[0];

    it("are a region with its pattern, and each other one by itself", () => {
        expect(of(Mask.noise({ scale: 2 }), Mask.top({ spread: 0.3 }), Mask.picture("a.png"), Mask.rim(), Mask.shader(MOSS))).toMatchObject({
            where: "top", spread: 0.3, pattern: "noise", scale: 2,
            also: [{ where: "rim", pattern: "even" }, { where: "all", pattern: "picture", picture: "a.png", scale: 1 }, { where: "all", pattern: "shader", shader: { source: MOSS } }],
        });
        // The second top is broken up by a noise of its own.
        expect(of(Mask.top({ noise: null }), Mask.creases())).toMatchObject({ where: "top", pattern: "even", also: [{ where: "creases", pattern: "noise", sized: 1 }] });
        expect(of(Mask.rim(), Mask.noise())).not.toHaveProperty("also");
    });

    it("are tweened each with its own, and switched at the end where they aren't alike", () => {
        const at = (spread: number, reach: number, source = MOSS): MaterialLayer3D => ({ mask: [Mask.rim({ spread }), Mask.facing({ spread: 1 - spread }), Mask.shader(source, { uniforms: { reach } })], height: reach / 100, material: matt });
        const [mid] = lerpMaterialLayers3D([at(0.2, 0)], [at(0.6, 4)], 0.5)!;
        expect(mid).toMatchObject({ mask: [{ type: "rim", spread: expect.closeTo(0.4) }, { type: "facing", spread: expect.closeTo(0.6) }, { type: "shader", source: MOSS, uniforms: { reach: 2 } }], height: 0.02 });
        expect(checkMaterialLayers3D([mid]).issues).toEqual([]);
        const other = at(0.6, 4, `${MOSS} `);
        expect(lerpMaterialLayers3D([at(0.2, 0)], [other], 0.5)).toEqual([at(0.2, 0)]);
        expect(lerpMaterialLayers3D([at(0.2, 0)], [other], 1)).toEqual([other]);
    });
});

describe("a mask written in WGSL", () => {
    it("is one script, in code as in a document", () => {
        const made = Mask.shader(MOSS, { uniforms: { wet: true }, textures: { grain: "a.png" } });
        const written = { type: "shader", source: MOSS, uniforms: { wet: 1 }, textures: [{ name: "grain", src: "a.png" }] };
        const drawn = (mask: unknown) => checkMaterialLayers3D([{ mask, material: matt }] as never);
        expect(drawn(made)).toEqual(drawn(written));
        expect(drawn(made)).toMatchObject({ layers: [{ where: "all", pattern: "shader", shader: { uniforms: { wet: 1 }, textures: { grain: "a.png" } } }], issues: [] });
    });

    it("says what is wrong, and leaves its layer out", () => {
        const said = (mask: object) => { const { layers, issues } = checkMaterialLayers3D([{ mask, material: matt }] as never); return [layers.length, issues.join()]; };
        expect(said({ type: "shader" })).toEqual([0, "Layer 1 has a wrong mask: Mask.shader needs its WGSL `source`, a string; it is not drawn."]);
        expect(said({ type: "shader", source: MOSS, uniforms: { "no-name": 1 } })).toEqual([0, expect.stringMatching(/"no-name" is not a name/)]);
        expect(said({ type: "shader", source: MOSS, scale: 3 })).toEqual([1, expect.stringMatching(/type "shader" with `scale`/)]);
        expect(() => Mask.shader("")).toThrow(/Mask.shader.*WGSL source/);
    });

    it("has its pictures loaded, hidden or not, on a lit material and on a surface", () => {
        const layers = [{ mask: [Mask.top(), Mask.shader(MOSS, { textures: { grain: "a.png" } })], material: matt }, { hidden: true, mask: Mask.shader(MOSS, { textures: { grain: "b.png" } }), material: matt }];
        for (const material of [{ layers }, Mat.shader("fn surface", { layers })]) {
            const seen: unknown[] = [];
            forEachTexture3D(new Graphics3D().sphere({ radius: 1, material }), (t) => seen.push(t));
            expect(seen).toEqual(["a.png", "b.png"]);
        }
    });
});

describe("lerpMaterialLayers3D", () => {
    it("blends the numbers and materials of matching layers", () => {
        const [mid] = lerpMaterialLayers3D([{ ...dirt, strength: 0, material: { fill: "#000000", roughness: 0 } }], [{ ...dirt, material: { fill: "#ffffff", roughness: 1, coat: { amount: 1 } } }], 0.5)!;
        expect(mid.strength).toBeCloseTo(0.4);
        expect(mid.material).toEqual({ fill: [0.5, 0.5, 0.5, 1], roughness: 0.5, coat: { amount: 0.5 } });
    });

    it("fades a layer in from nothing and switches a changed shape at the end", () => {
        const [fading] = lerpMaterialLayers3D(undefined, [dirt], 0.25)!;
        expect(fading.strength).toBeCloseTo(0.2);
        const mark = { ...dirt, material: matt };
        for (const other of [wear, mark]) {
            expect(lerpMaterialLayers3D([dirt], [other], 0.5)).toEqual([dirt]);
            expect(lerpMaterialLayers3D([dirt], [other], 1)).toEqual([other]);
        }
    });

    it("keeps what is no layer as it is, for the check to tell of", () => {
        for (const odd of [{ fill: "white" }, null, "wear", { material: null }, { material: "red" }]) {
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
        const g3 = new Graphics3D().sphere({ radius: 1, material: { layers: [wear, { ...wear, hidden: true, mask: Mask.picture("/smudges.png") }, dirt] } });
        forEachTexture3D(g3, (t) => seen.push(t));
        expect(seen).toEqual(["/scratches.png", "/smudges.png"]);
    });

    it("loads what a layer is made of", () => {
        const seen: unknown[] = [];
        forEachTexture3D(new Graphics3D().sphere({ radius: 1, material: { layers: [{ material: { maps: { color: "/moss.jpg", normal: "/moss-n.jpg" } } }] } }), (t) => seen.push(t));
        expect(seen).toEqual(["/moss.jpg", "/moss-n.jpg"]);
    });
});
