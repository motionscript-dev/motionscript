import { describe, expect, it } from "vitest";

import { fieldOfView3D, lensOf3D } from "@/render3d/camera";
import { howLit, lerpStageLights, resolveStageLights } from "@/components/modules/lights3d";
import { Graphics3D } from "@/render3d/graphics3d";
import { looksOf3D } from "@/render3d/looks";
import { Scene3D } from "@/render3d/scene3d";
import { forEachTexture3D } from "@/render3d/walk";
import { fitLight3D, kelvin3D, Light, type LightData3D, LIGHT_DEFAULTS, LIGHT_TYPES, lightColor3D, lightIssues3D } from "@/render3d/light";
import { fogLengths3D } from "@/render3d/scene-settings";

const bright = ([r, g, b]: readonly number[]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

describe("a light's colour", () => {
    it("is white at 6500 kelvin, warm below and blue above, and always as bright", () => {
        for (const v of kelvin3D(6500)) expect(v).toBeCloseTo(1, 6);
        const ratio = (k: number) => kelvin3D(k)[0] / kelvin3D(k)[2];
        const all = [1700, 2700, 3200, 4000, 5600, 6500, 9000, 12000].map(ratio);
        expect(all.slice(1).every((r, i) => r < all[i])).toBe(true);
        for (const k of [2700, 3200, 5600, 9000]) expect(bright(kelvin3D(k)), `${k}`).toBeCloseTo(1, 6);
        // From a black body's published chromaticities: (0.4234, 0.3990) at 3200 K over (0.3135, 0.3237) at 6500 K.
        const [r, g, b] = kelvin3D(3200);
        expect([r / g, b / g]).toEqual([expect.closeTo(1.83, 1), expect.closeTo(0.358, 2)]);
    });

    it("is its colour seen in its temperature", () => {
        expect(lightColor3D([1, 1, 1, 1])).toEqual([1, 1, 1]);
        const warm = kelvin3D(3200);
        expect(lightColor3D([1, 0, 1, 1], 3200)).toEqual([warm[0], 0, warm[2]]);
    });
});

describe("what is wrong with a light", () => {
    it("is nothing for each kind as it starts", () => {
        for (const type of LIGHT_TYPES.filter((t) => t !== "shader")) expect(lightIssues3D(LIGHT_DEFAULTS[type]), type).toEqual([]);
        expect(lightIssues3D({ type: "sun", temperature: 5600, size: undefined })).toEqual([]);
    });

    it("names what each light of another engine is here", () => {
        const now = { directional: "sun", hemisphere: "sky", point: "lamp", area: "softBox" };
        for (const [old, type] of Object.entries(now)) {
            expect(lightIssues3D({ type: old, intensity: 2 }), old).toEqual([expect.stringContaining(`A light of type "${old}" is a \`${type}\` now`)]);
        }
        expect(lightIssues3D({ type: "laser" })).toEqual(['There is no light of type "laser". It can be ambient, sun, sky, lamp, spot, softBox, shader.']);
        expect(lightIssues3D("sun")).toHaveLength(1);
        // Read off the prototype, it would be a function.
        expect(lightIssues3D({ type: "constructor" })).toEqual([expect.stringContaining("There is no light of type")]);
    });

    it("says what a field that is gone, or is another light's, is now", () => {
        const said = (light: object) => lightIssues3D(light).join();
        expect(said({ type: "spot", decay: 0 })).toMatch(/no `decay` \(light falls off with the square of the distance/);
        expect(said({ type: "lamp", params: {} })).toMatch(/no `params` \(nothing ever read it\)/);
        expect(said({ type: "sun", position: [1, 2, 3] })).toMatch(/no `position` \(it is aimed with `orbit` and `elevation`\)/);
        expect(said({ type: "sky", temperature: 5000 })).toMatch(/no `temperature`/);
        expect(said({ type: "softBox", shadow: false })).toBe("");
        expect(said({ type: "softBox", size: 1 })).toMatch(/no `size`/);
        expect(said({ type: "sun", shadow: { softness: 1 } })).toMatch(/true, false or a `Light\.shader.*not options/);
    });
});

describe("a value of a light", () => {
    it("says what it should be, and what it stays", () => {
        const said = (light: object) => lightIssues3D(light).join();
        expect(said({ type: "sun", intensity: "1" })).toBe('A `sun` light\'s `intensity` is a number, 0 or more, not "1". It stays 1.');
        expect(said({ type: "sun", intensity: NaN })).toMatch(/not NaN\. It stays 1/);
        expect(said({ type: "sun", temperature: "warm" })).toMatch(/in kelvin.*not "warm"\. It is left out/);
        for (const wrong of [
            { type: "sun", intensity: -1 }, { type: "sun", color: "notacolor" }, { type: "sun", temperature: 0 }, { type: "sun", size: -5 }, { type: "sun", elevation: "high" }, { type: "sun", shadow: "soft" },
            { type: "lamp", position: "above" }, { type: "lamp", position: [1, 2] }, { type: "lamp", distance: -1 },
            { type: "spot", angle: 0 }, { type: "spot", angle: 170 }, { type: "spot", penumbra: 5 }, { type: "softBox", width: 0 }, { type: "softBox", height: -3 }, { type: "sky", ground: 7 },
        ]) expect(lightIssues3D(wrong), JSON.stringify(wrong)).toHaveLength(1);
        for (const same of [{ type: "spot", target: [3, 5, 3] }, { type: "softBox", position: { x: 0, y: 0, z: 0 } }]) expect(said(same)).toMatch(/are one point.*shines nowhere/);
        for (const right of [{ type: "sun", color: "rgb(255 0 0)", intensity: 0 }, { type: "lamp", position: { x: 1, y: 2, z: 3 }, intensity: null }]) expect(lightIssues3D(right)).toEqual([]);
        const computed = (v: unknown) => typeof v === "string" && v.startsWith("=");
        expect(lightIssues3D({ type: "spot", intensity: "=2", position: [0, "=1", 0] }, computed)).toEqual([]);
    });

    it("is its default where it is wrong", () => {
        expect(fitLight3D({ type: "sun", intensity: "1", color: "red", size: NaN } as never)).toEqual({ type: "sun", color: "red" });
    });
});


describe("a light written in WGSL", () => {
    const SLIDE = "fn light(in: LightIn) -> Light { return new_light(in); }", INK = "fn shadow(in: ShadowIn) -> vec3f { return vec3f(in.lit); }";

    it("is a spot with a script, in code as in a document", () => {
        const made = Light.shader(SLIDE, { position: [0, 3, 4], intensity: 2, uniforms: { open: true }, textures: { slide: "a.png" } });
        expect(made).toEqual({ type: "shader", position: [0, 3, 4], intensity: 2, source: SLIDE, language: "wgsl", contract: 1, uniforms: { open: 1 }, textures: { slide: "a.png" } });
        const written = { type: "shader", source: SLIDE, position: [0, 3, 4], intensity: 2, uniforms: { open: 1 }, textures: [{ name: "slide", src: "a.png" }] };
        expect(resolveStageLights([written as never])).toEqual(resolveStageLights([made]));
        expect(resolveStageLights([made])[0]).toMatchObject({ angle: 30, target: { x: 0, y: 0, z: 0 }, shadow: true });
        expect(lightIssues3D(written)).toEqual([]);
        expect(lightIssues3D({ type: "sun", shadow: Light.shader(INK) })).toEqual([]);
        expect(lightIssues3D(Light.shader(SLIDE, { angle: 180 }))).toEqual([]);
    });

    it("is parallel by its angles", () => {
        const [sun] = resolveStageLights([Light.shader(SLIDE, { orbit: 40 })]);
        expect(sun).toMatchObject({ orbit: 40, elevation: LIGHT_DEFAULTS.sun.elevation, size: LIGHT_DEFAULTS.sun.size });
        expect(sun).not.toHaveProperty("position");
        expect(lightIssues3D(Light.shader(SLIDE, { orbit: 40, position: [1, 2, 3] })).join()).toMatch(/parallel.*`position` does nothing/);
    });

    it("says what is wrong", () => {
        const said = (light: object) => lightIssues3D(light).join();
        expect(said({ type: "shader" })).toMatch(/needs its WGSL `source`/);
        expect(said({ type: "shader", source: SLIDE, uniforms: { "no-name": 1 } })).toMatch(/"no-name" is not a name/);
        expect(said({ type: "shader", source: SLIDE, width: 3 })).toMatch(/has no `width`/);
        expect(said({ type: "sun", shadow: { type: "shader" } })).toMatch(/needs its WGSL `source`/);
        expect(said({ type: "sun", shadow: Light.shader(INK, { intensity: 2 }) })).toMatch(/`intensity` of it does nothing/);
        expect(said({ type: "sun", shadow: { size: 3 } })).toMatch(/true, false or a `Light.shader/);
        expect(() => Light.shader("")).toThrow(/WGSL source/);
    });

    it("blends its values and its shadow's, and changes to another script at the end", () => {
        const of = (a: number, source = SLIDE) => resolveStageLights([Light.shader(source, { uniforms: { a }, intensity: a, shadow: Light.shader(INK, { uniforms: { b: a * 2 } }) })]);
        expect(lerpStageLights(of(0), of(1), 0.5)[0]).toMatchObject({ source: SLIDE, uniforms: { a: 0.5 }, intensity: 0.5, shadow: { source: INK, uniforms: { b: 1 } } });
        const other = `${SLIDE} `;
        expect(lerpStageLights(of(0), of(1, other), 0.5)[0]).toMatchObject({ source: SLIDE, intensity: 0 });
        expect(lerpStageLights(of(0), of(1, other), 1)[0]).toMatchObject({ source: other });
    });

    it("is compiled with what it lights, once for all of one source, and its pictures are loaded", () => {
        const scene = (...lights: LightData3D[]) => lights.reduce((s, light) => s.light(light), new Scene3D().draw(new Graphics3D().box({})));
        const slide = (src: string, a = 1) => Light.shader(SLIDE, { uniforms: { a }, textures: { slide: src } });
        const lights = (s: Scene3D) => looksOf3D(s).find((l) => l.kind === "mesh")!.lights?.length;
        expect(lights(scene({ type: "sun" }))).toBeUndefined();
        expect(lights(scene(slide("a.png", 1), slide("a.png", 2)))).toBe(1);
        expect(lights(scene(slide("a.png"), slide("b.png"), { type: "sun", shadow: Light.shader(INK) }))).toBe(3);
        expect(looksOf3D(scene(slide("a.png", 1)))).toEqual(looksOf3D(scene(slide("a.png", 2))));
        const loaded: unknown[] = [];
        forEachTexture3D(scene(slide("a.png"), { type: "sun", shadow: slide("b.png") }), (t) => loaded.push(t));
        expect(loaded).toEqual(["a.png", "b.png"]);
    });
});

describe("a lens", () => {
    it("sees as much as its field of view says, both ways round, on the part of the sensor the picture has", () => {
        // 24 mm of a full frame sensor's height behind 50 mm; 16:9 uses its whole width.
        expect(fieldOfView3D({}, 3 / 2)).toBeCloseTo(26.99, 2);
        expect(fieldOfView3D({ lens: 50 }, 16 / 9)).toBeCloseTo((2 * Math.atan(36 / (16 / 9) / 2 / 50) * 180) / Math.PI, 9);
        // On its side for a tall picture, cut from the middle for a square one.
        expect(fieldOfView3D({ lens: 50 }, 2 / 3)).toBeCloseTo((2 * Math.atan(18 / 50) * 180) / Math.PI, 9);
        expect(fieldOfView3D({ lens: 50 }, 1)).toBeCloseTo(26.99, 2);
        for (const aspect of [0.5, 1, 1.5, 16 / 9, 2.4]) for (const lens of [14, 50, 200]) {
            expect(lensOf3D(fieldOfView3D({ lens, sensor: 24 }, aspect), 24, aspect)).toBeCloseTo(lens, 9);
        }
        expect(fieldOfView3D({ lens: 50, fov: 40 }, 1)).toBe(40);
    });
});

describe("a fog that names no lengths", () => {
    it("begins where the camera looks, however large the scene", () => {
        for (const looks of [0.1, 8, 900]) {
            const { near, far, density } = fogLengths3D(looks);
            expect([near / looks, far / looks]).toEqual([1, 4]);
            expect(Math.exp(-((density * looks) ** 2))).toBeCloseTo(0.85, 9);
        }
    });
});

describe("a light for some objects", () => {
    it("is every kind's, and a list of names", () => {
        for (const type of LIGHT_TYPES.filter((t) => t !== "shader")) expect(lightIssues3D({ type, only: ["hero"] }), type).toEqual([]);
        expect(lightIssues3D({ type: "sky", only: null })).toEqual([]);
        expect(lightIssues3D({ type: "sun", only: "hero" })).toEqual([expect.stringMatching(/a list of nodes.*not "hero"\. It is left out/)]);
        expect(resolveStageLights([{ type: "sun" }, { type: "sky", only: null }]).some((l) => "only" in l)).toBe(false);
    });

    it("is for them until the tween lands", () => {
        const [some, all] = resolveStageLights([{ type: "sun", only: ["a", "b", "c", "d"] }, { type: "sun", intensity: 0 }]);
        expect(lerpStageLights([some], [all], 0.5)).toMatchObject([{ intensity: 0.5, only: ["a", "b", "c", "d"] }]);
        expect("only" in lerpStageLights([some], [all], 1)[0]).toBe(false);
        expect("only" in lerpStageLights([all], [some], 0.5)[0]).toBe(false);
    });

    it("leaves the studio as strong for the rest", () => {
        const lit = (light: LightData3D) => howLit(new Scene3D().light(light), { x: 0, y: 0, z: 0 });
        expect(lit({ type: "sun" }).light).toBe(1);
        expect(lit({ type: "sun", only: ["hero"] })).toEqual({ light: 0, cast: 0 });
    });
});
