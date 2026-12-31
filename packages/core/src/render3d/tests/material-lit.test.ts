import { describe, expect, it } from "vitest";
import { Fills } from "@/attributes/shape/fill/chain";
import { Graphics2D } from "@/render/graphics2d";
import { Mat } from "@/render3d/builders";
import { bareMaterial3D } from "@/render3d/looks";
import type { LitMaterial3D } from "@/render3d/material";
import { changeMaterial3D, lerpMaterial3D, lerpParts3D, materialKindIssue3D, partMaterial3D, resolveLitMaterial3D } from "@/render3d/material-lit";
import { GROUP_NAMES, MATERIAL_GROUPS, materialProperties, movedOption } from "@/render3d/material-table";

const said = (material: object) => resolveLitMaterial3D(material as LitMaterial3D).issues.map(({ at, message }) => `${at}: ${message}`);

describe("resolveLitMaterial3D", () => {
    it("fills in what a material leaves out", () => {
        expect(resolveLitMaterial3D({})).toMatchObject({
            lighting: { type: "realistic" }, roughness: 1, metalness: 0, ior: 1.5, environment: 1, flat: false,
            coat: { amount: 0 }, sheen: { amount: 0 }, subsurface: { amount: 0 }, glass: { amount: 0 }, brushed: { amount: 0 }, film: { amount: 0 }, mirror: { amount: 0 },
            relief: { normal: 1, occlusion: 1, height: 0, level: 0.5, by: "vertices" }, layers: [], issues: [],
        });
    });

    it("turns a group on by its being there", () => {
        const m = resolveLitMaterial3D({ coat: {}, sheen: {}, subsurface: {}, glass: { thickness: 0.2, tint: "green" }, brushed: {}, film: {}, mirror: {} });
        expect([m.coat, m.sheen, m.subsurface, m.glass, m.brushed.amount, m.film, m.mirror]).toEqual([
            { amount: 1, roughness: 0 }, { amount: 1, color: "#ffffff", roughness: 1 }, { amount: 1, color: "#ffffff", radius: 0.02 }, { amount: 1, thickness: 0.2, tint: "green", tintDepth: 0.2 },
            1, { amount: 1, thickness: [400, 400], ior: 1.3, map: undefined }, { amount: 1, fade: 0 },
        ]);
        expect(m.issues).toEqual([]);
    });

    it("reads a packed picture for each of its channels, and one of its own over it", () => {
        const { maps, metalness, roughness } = resolveLitMaterial3D({ maps: { orm: "orm.png", roughness: "r.png" } });
        expect(maps).toMatchObject({ occlusion: "orm.png", roughness: "r.png", metalness: "orm.png" });
        // The picture is multiplied by these.
        expect([metalness, roughness]).toEqual([1, 1]);
        expect(resolveLitMaterial3D({ metalness: 0, maps: { orm: "orm.png" } }).metalness).toBe(0);
    });

    it("places every picture by `maps`, or by the fill's own place", () => {
        const place = { projection: "uv", size: null, offset: [0, 0], rotation: 0, center: [0, 0], sharpness: 4, breakup: null };
        expect(resolveLitMaterial3D({ maps: { color: "c.png", repeat: 3 } })).toMatchObject({ placement: { ...place, repeat: [3, 3] }, wrap: "repeat" });
        expect(resolveLitMaterial3D({ fill: { src: "c.png", repeat: { x: 2, y: 1 }, rotation: 90 } })).toMatchObject({ placement: { ...place, repeat: [2, 1], rotation: 90 }, wrap: "clamp" });
        expect(resolveLitMaterial3D({ maps: { color: "c.png", size: 0.5, projection: "world" } }).placement).toMatchObject({ size: [0.5, 0.5], projection: "world" });
    });

    it("draws the height picture only with a height", () => {
        expect(resolveLitMaterial3D({ maps: { height: "h.png" } }).maps.height).toBeUndefined();
        expect(resolveLitMaterial3D({ maps: { height: "h.png" }, relief: { height: 0.01 } }).maps.height).toBe("h.png");
    });

    it("multiplies a picture by a noise, whichever of them is the fill", () => {
        const noise = { noise: "fbm", scale: 3 } as const;
        for (const material of [{ fill: noise, maps: { color: "c.png" } }, { fill: "c.png", maps: { color: noise } }]) {
            const { maps, issues } = resolveLitMaterial3D(material);
            expect([maps.color, maps.tint, issues]).toEqual(["c.png", noise, []]);
        }
        expect(resolveLitMaterial3D({ fill: noise, maps: { color: "c.png" } }).wrap).toBe("repeat");
        expect(resolveLitMaterial3D({ fill: "c.png", maps: { color: noise } }).wrap).toBe("clamp");
        expect(said({ fill: noise, maps: { color: noise } })[0]).toMatch(/^fill: .*both noises: only `fill` is drawn/);
        expect(bareMaterial3D(Mat.lit({ fill: noise, maps: { color: "c.png" } }))).toMatchObject({ fill: { noise: "fbm" }, maps: { color: expect.anything() } });
    });

    it("says what is not drawn as written, and what to write", () => {
        expect(said({ clearcoat: 1 })).toEqual(["clearcoat: A material has no `clearcoat`: it is now `coat: { amount }`."]);
        expect(said({ coat: 0.8 })).toEqual(["coat: `coat` is a group of values, not 0.8: write `coat: { amount: … }`."]);
        expect(said({ coat: { rougness: 0.1 } })).toEqual(["coat.rougness: `coat` has no `rougness`: did you mean `roughness`?"]);
        expect(said({ rougness: 0.1 })).toEqual(["rougness: A material has no `rougness`: did you mean `roughness`?"]);
        expect(said({ maps: { normal: { noise: "fbm", size: 0.1 } } })).toEqual(["maps.normal.size: A noise has no `size`: `scale` is how many features go to a metre, so a size of 0.02 is `scale: 50`."]);
        expect(said({ fill: { noise: "fbm", octave: 3 } })).toEqual(["fill.octave: A noise has no `octave`: did you mean `octaves`?"]);
        expect(said({ roughness: 40 })).toEqual(["roughness: `roughness` is 40, and goes from 0 to 1. It is drawn as 1."]);
        expect(said({ roughness: NaN })).toEqual(["roughness: `roughness` is NaN, not a number."]);
        expect(said({ glass: { thickness: 0 }, metalness: 1 })[0]).toMatch(/^glass: No light goes through metal/);
        expect(said({ maps: { occlusion: { src: "o.png", second: true } as never } })).toEqual([]);
        expect(said({ maps: { normal: { src: "n.png", colorSpace: "srgb" } } })[0]).toMatch(/^maps\.normal: .*leave `colorSpace` out/);
        expect(said({ maps: { normal: { src: "n.png", repeat: [2, 2] } } })[0]).toMatch(/^maps\.normal: .*placed together/);
        expect(said({ maps: { color: "c.png", projection: "object" } })[0]).toMatch(/^maps\.size: .*what one tile covers in metres/);
        expect(said({ maps: { color: "c.png", size: 0 } })[0]).toMatch(/^maps\.size: .*more than 0/);
        expect(said({ maps: { orm: { noise: "fbm" } } })[0]).toMatch(/^maps\.orm: .*can't be a noise/);
        expect(said({ fill: "a.png", maps: { color: "b.png" } })[0]).toMatch(/^fill: .*only `fill` is drawn/);
        expect(said({ relief: { height: 0.1 } })[0]).toMatch(/^relief\.height: .*give `maps: { height/);
        expect(said({ lighting: "unlit" })[0]).toMatch(/^lighting: .*write `Lighting.realistic\(\)`/);
        expect(said({ lighting: { type: "unlit", ramp: "r.png" } })[0]).toMatch(/^lighting: .*no `ramp`/);
        expect(said({ shading: "toon" })[0]).toMatch(/^shading: .*is its `lighting`/);
        expect(said({ lighting: { type: "unlit" }, coat: {} })[0]).toMatch(/^lighting: .*draws no `coat`/);
        expect(said({ ramp: "r.png" })[0]).toMatch(/^ramp: .*`Lighting.toon\({ ramp }\)`/);
        expect(said({ layers: 3 })[0]).toMatch(/^layers: /);
    });

    it.each<[object, RegExp]>([
        [{ lighting: { type: "unlit" }, emission: "#ff0000" }, /^lighting: .*draws no `emission`: leave it out/],
        [{ lighting: { type: "unlit" }, maps: { normal: "n.png" } }, /^lighting: .*`maps\.normal`/],
        [{ lighting: { type: "unlit" }, roughness: 0.2, metalness: 1, environment: 0 }, /^lighting: .*`roughness`, `metalness` or `environment`/],
        [{ lighting: { type: "toon" }, metalness: 1 }, /^lighting: .*draws no `metalness`/],
        [{ maps: { emission: "e.png" } }, /^maps\.emission: .*add `emission: "#ffffff"`/],
        [{ maps: { height: "h.png" } }, /^maps\.height: .*add `relief: \{ height: … \}`/],
        [{ relief: { by: "pixels" } }, /^relief\.by: .*add `relief: \{ height: … \}`/],
        [{ relief: { normal: 2 } }, /^relief\.normal: .*add `maps: \{ normal: … \}`/],
        [{ relief: { occlusion: 0.5 } }, /^relief\.occlusion: .*add `maps: \{ occlusion: … \}`/],
        [{ emissionStrength: 5 }, /^emissionStrength: .*add `emission`/],
        [{ sheen: { color: "notacolor" } }, /^sheen\.color: `sheen\.color` is "notacolor", which is no colour: write one like/],
        [{ subsurface: { radius: -1 } }, /^subsurface\.radius: /],
        [{ metalness: 1, subsurface: {} }, /^subsurface: /],
        [{ emission: "notacolor" }, /^emission: .*no colour: write one like/],
        [{ glass: { tint: [1, 0] } }, /^glass\.tint: .*no colour/],
        [{ fill: "notacolor" }, /^fill: .*no colour.*picture's path/],
        [{ fill: 5 }, /^fill: `fill` is 5: write a colour/],
        [{ maps: { color: "c.png", repeat: 0 } }, /^maps\.repeat: .*Write 1 or more, or `size`/],
        [{ maps: { size: [1, 2, 3] } }, /^maps\.size: .*write a number, or two/],
        [{ maps: { size: [1] } }, /^maps\.size: .*write a number, or two/],
        [{ faces: "double" }, /^faces: `faces` is "double", not "front", "back" or "both": write one of those\. It is drawn as "front"/],
        [{ flat: "yes" }, /^flat: `flat` is "yes": write `true` or `false`/],
        [{ film: { thickness: 0.4 } }, /^film\.thickness: .*counts in nanometres: .*write 400\./],
        [{ glass: { tint: "red", tintDepth: 0.1 } }, /^glass\.thickness: .*add `thickness`.*thin pane/],
        [{ glass: { tint: "red", thickness: 1, tintDepth: 0 } }, /^glass\.tintDepth: .*more than 0/],
    ])("%j is a mistake, and names what to write", (material, message) => {
        expect(said(material)).toEqual([expect.stringMatching(message)]);
    });

    it.each([null, undefined, 3, "steel"])("draws a plain surface for %j", (material) => {
        const { roughness, issues } = resolveLitMaterial3D(material as never);
        expect([roughness, issues[0].at]).toEqual([1, "material"]);
    });

    it.each<object>([
        { glass: {} }, { glass: { tint: "red" } }, { glass: { tint: "red", thickness: 0 } }, { glass: { thickness: 0.2, tint: "rgb(200 20 20)", tintDepth: 0.1 } },
        { emission: "tomato", emissionStrength: 2 }, { maps: { orm: "orm.png" }, relief: { occlusion: 0.5 } }, { faces: "both", flat: true, wireframe: false },
        { lighting: { type: "toon" }, emission: "red", maps: { orm: "orm.png", normal: "n.png" } }, { lighting: { type: "unlit" }, fill: [1, 0, 0, 1], maps: { color: "c.png" } }, { film: { thickness: [100, 400] } },
    ])("%j is nothing to speak of", (material) => {
        expect(said(material)).toEqual([]);
    });

    it("tints a pane by its own thickness, however thin", () => {
        expect(resolveLitMaterial3D({ glass: { tint: "red" } }).glass).toMatchObject({ amount: 1, thickness: 0, tintDepth: 0 });
        expect(resolveLitMaterial3D({ glass: { tint: "red", thickness: 0.3 } }).glass).toMatchObject({ thickness: 0.3, tintDepth: 0.3 });
    });

    it("has nothing to say of any value at the edge of its range", () => {
        for (const group of GROUP_NAMES) {
            for (const [key, field] of Object.entries(MATERIAL_GROUPS[group])) {
                if (field.kind !== "number") continue;
                for (const value of [field.min, field.max]) {
                    if (value === undefined) continue;
                    expect(said({ [group]: { [key]: value } }).filter((line) => line.startsWith(`${group}.${key}:`) && line.includes("goes")), `${group}.${key}`).toEqual([]);
                }
            }
        }
    });

    it("names a kind there is no more", () => {
        expect(materialKindIssue3D("physical")).toMatch(/^There is no "physical" material: write `Mat\.lit/);
        expect(materialKindIssue3D("basic")).toContain("lighting: Lighting.unlit()");
        expect(materialKindIssue3D("wood")).toMatch(/the kinds are "lit", "normal"/);
        expect(materialKindIssue3D(undefined)).toBeUndefined();
        expect(movedOption("sparkle")).toBeUndefined();
    });
});

describe("what a picture in `fill` spans", () => {
    const sunset = [{ type: "linear-gradient", colors: ["#f00", "#00f"] }] as never;
    const resolve = (material: object) => resolveLitMaterial3D(material as LitMaterial3D);
    const span = (material: object) => resolve(material).fillPlace?.span ?? null;

    it("is the whole object for gradients, with or without colours among them", () => {
        for (const type of ["linear-gradient", "radial-gradient", "conic-gradient"]) expect(span({ fill: [{ type, colors: ["#f00", "#00f"] }] }), type).toBe("object");
        expect(span({ fill: Fills.linearGradient(["red", "blue"]) })).toBe("object");
        expect(span({ fill: { type: "linear-gradient", colors: ["red", "blue"] } })).toBe("object");
        expect(span({ fill: ["#fff", { type: "solid", color: "#000" }, ...(sunset as object[])] })).toBe("object");
    });

    it("is each side for any other picture, which lies with the material's", () => {
        for (const fill of ["a.png", { src: "a.png" }, [{ type: "image", src: "a.png" }], [{ type: "stripe", gap: 4 }], [...(sunset as object[]), { type: "image", src: "a.png" }], new Graphics2D().rect({ width: 4, height: 4 })]) {
            expect(resolve({ fill }).fillPlace).toBeNull();
            expect(resolve({ fill }).wrap).toBe("clamp");
        }
    });

    it("is what `fillSpan` says", () => {
        expect(span({ fill: sunset, fillSpan: "side" })).toBeNull();
        expect(span({ fill: "a.png", fillSpan: "object" })).toBe("object");
        expect(resolve({ fill: { src: "a.png", repeat: 2 }, fillSpan: "object" })).toMatchObject({ fillPlace: { span: "object", repeat: [2, 2] }, placement: { repeat: [1, 1] }, wrap: "repeat" });
        expect(said({ fill: "a.png", fillSpan: "face" })).toEqual([expect.stringMatching(/^fillSpan: .*not "object" or "side"/)]);
    });

    it("leaves `maps` where they are, and isn't moved by them", () => {
        const maps = { normal: "n.png", size: 0.5, projection: "object" };
        expect(resolve({ fill: "a.png", maps })).toMatchObject({ maps: { color: "a.png" }, fillPlace: { span: "side", repeat: [1, 1] }, placement: { size: [0.5, 0.5], projection: "object" }, wrap: "repeat", issues: [] });
        expect(resolve({ fill: sunset, maps })).toMatchObject({ fillPlace: { span: "object" }, placement: { size: [0.5, 0.5] }, issues: [] });
    });

    it("says that `maps` places nothing where there are none", () => {
        expect(said({ fill: "a.png", maps: { size: 0.5 } })).toEqual([expect.stringMatching(/^maps\.size: .*`maps: \{ color \}`/)]);
    });

    it("is nothing to a colour, a noise or a picture of `maps`", () => {
        for (const material of [{ fill: "#f00" }, { fill: { noise: "fbm" } }, { maps: { color: "c.png" } }, { fill: { noise: "fbm" }, maps: { color: "c.png", size: 1 } }]) {
            expect(resolve({ ...material, fillSpan: "object" })).toMatchObject({ fillPlace: null, issues: [] });
        }
    });

    it("changes at the end of a tween, and a part takes the mesh's", () => {
        expect(lerpMaterial3D<LitMaterial3D>({ fillSpan: "side" }, { fillSpan: "object" }, 0.5)).toEqual({ fillSpan: "side" });
        expect(partMaterial3D({ type: "lit", fillSpan: "side" }, { fill: "red" })).toMatchObject({ fillSpan: "side" });
    });
});

describe("hiding a repeat", () => {
    it("moves patches anywhere, or by whole steps of what is in the pictures", () => {
        const breakup = (maps: object) => resolveLitMaterial3D({ maps: { color: "c.png", ...maps } } as LitMaterial3D).placement.breakup;
        expect(breakup({ size: 1 })).toBeNull();
        expect(breakup({ breakup: true })).toEqual([1000, 1000]);
        expect(breakup({ breakup: true, breakupGrid: 4 })).toEqual([4, 4]);
        expect(breakup({ breakup: true, breakupGrid: [5, 7.2] })).toEqual([5, 7]);
        expect(said({ maps: { color: "c.png", breakupGrid: 4 } })).toEqual([expect.stringMatching(/^maps\.breakupGrid: .*add `breakup: true`/)]);
    });
});

describe("tweening a material", () => {
    it("brings a group up from nothing, at the values it will have", () => {
        expect(lerpMaterial3D<LitMaterial3D | undefined>(undefined, { coat: { roughness: 0.2 } }, 0.25)).toEqual({ coat: { amount: 0.25, roughness: 0.2 } });
        expect(lerpMaterial3D<LitMaterial3D>({ sheen: { amount: 0.8, color: "red" } }, {}, 0.5)).toEqual({ sheen: { amount: 0.4, color: "red" } });
        expect(lerpMaterial3D<LitMaterial3D>({}, { subsurface: { color: "red", radius: 0.02 } }, 0.5)).toEqual({ subsurface: { amount: 0.5, color: "red", radius: 0.02 } });
    });

    it("moves each number and colour from what it is unless said", () => {
        const half = lerpMaterial3D<LitMaterial3D>({ roughness: 0.5, film: { thickness: 200 } }, { ior: 2.5, roughness: 1, film: { thickness: [300, 700] }, relief: { normal: 2 }, maps: { offset: [1, 0] } }, 0.5);
        expect(half).toEqual({ roughness: 0.75, ior: 2, film: { thickness: [250, 450] }, relief: { normal: 1.5 }, maps: { offset: [0.5, 0] } });
    });

    it("changes a picture, a switch and a kind at the end", () => {
        expect(lerpMaterial3D<LitMaterial3D>({ flat: false, maps: { color: "a.png" } }, { flat: true, maps: { color: "b.png" } }, 0.9)).toEqual({ flat: false, maps: { color: "a.png" } });
        const normal = Mat.normal();
        expect(lerpMaterial3D<object>({ coat: {} }, normal, 0.5)).toEqual({ coat: {} });
        expect(lerpMaterial3D<object>({ coat: {} }, normal, 1)).toBe(normal);
    });

    it("moves the parts both have", () => {
        const from = { lid: { roughness: 0 }, base: { roughness: 1 } };
        expect(lerpParts3D(from, { lid: { roughness: 1 } }, 0.5)).toEqual({ lid: { roughness: 0.5 }, base: { roughness: 1 } });
    });

    it("starts from what an unset value is drawn as", () => {
        const start = (from: LitMaterial3D, to: LitMaterial3D, under?: LitMaterial3D) => lerpMaterial3D(from, to, 1e-9, under);
        // All of the metal the picture shows, and none without one.
        for (const maps of [{ metalness: "m.png" }, { orm: "orm.png" }]) {
            expect(start({ maps }, { maps, metalness: 0 }).metalness).toBeCloseTo(1);
            expect(lerpMaterial3D<LitMaterial3D>({ maps }, { maps, metalness: 1 }, 0.5).metalness).toBe(1);
        }
        expect(start({}, { metalness: 1 }).metalness).toBeCloseTo(0);
        expect(start({ glass: { thickness: 0.4, tint: "red" } }, { glass: { thickness: 0.4, tint: "red", tintDepth: 0.1 } }).glass!.tintDepth).toBeCloseTo(0.4);
        expect((start({}, { fill: "#ff0000" }).fill as number[])[1]).toBeCloseTo(1);
        // The mesh's own, where there is one.
        expect((start({}, { fill: "#ff0000" }, { fill: "#0000ff" }).fill as number[])[2]).toBeCloseTo(1);
        expect(start({}, { roughness: 1 }, { roughness: 0.3 }).roughness).toBeCloseTo(0.3);
        expect(lerpParts3D(undefined, { lid: { roughness: 1 } }, 0.5, { type: "lit", roughness: 0.5 })).toEqual({ lid: { roughness: 0.75 } });
    });

    it("changes a size told in metres for one told in tiles at the end", () => {
        const tiles: LitMaterial3D = { maps: { color: "c.png", repeat: 4 } }, metres: LitMaterial3D = { maps: { color: "c.png", size: 0.5 } };
        expect(lerpMaterial3D(tiles, metres, 0.9).maps).toMatchObject({ repeat: 4, size: undefined });
        expect(lerpMaterial3D(metres, tiles, 0.9).maps).toMatchObject({ size: 0.5, repeat: undefined });
    });

    it("changes a group's values one by one", () => {
        expect(changeMaterial3D<LitMaterial3D>({ coat: { amount: 0.5, roughness: 0.1 } }, { coat: { amount: 1 }, ior: undefined })).toEqual({ coat: { amount: 1, roughness: 0.1 } });
    });
});

describe("partMaterial3D", () => {
    const mesh: LitMaterial3D = { type: "lit", fill: "red", roughness: 0.3, coat: { amount: 0.5, roughness: 0.2 } };

    it("takes what a part leaves out from the mesh, and a group whole from the part", () => {
        const part = { roughness: 0.9, coat: {} };
        expect(partMaterial3D(mesh, part)).toEqual({ type: "lit", fill: "red", roughness: 0.9, coat: {} });
        expect(partMaterial3D(mesh, part)).toBe(partMaterial3D(mesh, part));
    });

    it("takes nothing from it for a whole material", () => {
        const steel = Mat.lit({ metalness: 1 });
        expect(partMaterial3D(mesh, steel)).toBe(steel);
        expect(partMaterial3D(Mat.normal(), { roughness: 1 })).toEqual({ roughness: 1 });
    });
});

describe("materialProperties", () => {
    it("tells a host every value, its range and its default", () => {
        const properties = materialProperties();
        expect(properties.coat.properties!.roughness).toEqual({ kind: "number", default: 0, min: 0, max: 1, step: 0.01 });
        expect(properties.lighting).toMatchObject({ kind: "lighting3d" });
        expect(properties.fillSpan).toEqual({ kind: "enum", options: ["object", "side"] });
        expect(properties).not.toHaveProperty("roughness");
    });
});
