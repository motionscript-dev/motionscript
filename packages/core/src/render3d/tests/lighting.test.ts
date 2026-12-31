import { describe, expect, it } from "vitest";
import { Gpu } from "../gpu";
import { Graphics3D } from "../graphics3d";
import { lerpLighting3D, Lighting, lightingIssue3D, lightingOf, type LightingData3D } from "../lighting";
import { looksOf3D } from "../looks";
import { Mat } from "../builders";
import { lerpMaterial3D, resolveLitMaterial3D } from "../material-lit";
import { Scene3D } from "../scene3d";
import { forEachProgram3D, forEachTexture3D } from "../walk";

const HATCHING = "struct Params { spacing: f32 }\nfn respond(in: SurfaceIn, s: Surface, l: Light) -> vec3f { return s.color * u.spacing; }";

describe("a lighting written in WGSL", () => {
    const hatched = (spacing: number) => Lighting.shader(HATCHING, { uniforms: { spacing } });

    it("is a value with its source, as every 3D shader is", () => {
        expect(hatched(4)).toEqual({ type: "shader", source: HATCHING, language: "wgsl", contract: 1, uniforms: { spacing: 4 } });
        expect(() => Lighting.shader(" ")).toThrow("Lighting.shader needs its WGSL source");
        expect(() => Lighting.shader(HATCHING, { uniforms: { Spacing: 1 } })).toThrow('uniform "Spacing"');
    });

    it("is the same from a document, whose pictures and numbers may be lists", () => {
        const stored = { type: "shader", source: HATCHING, uniforms: [{ name: "spacing", value: 4 }], textures: [{ name: "paper", src: "paper.png" }], shaderId: "row" };
        expect(lightingIssue3D(stored)).toBeUndefined();
        expect(lightingOf(stored)).toEqual({ ...hatched(4), textures: { paper: "paper.png" } });
        // Every frame asks.
        expect(lightingOf(stored)).toBe(lightingOf(stored));
    });

    it("says what is wrong with it, and then the light is real", () => {
        expect(lightingIssue3D({ type: "shader" })).toMatch(/needs its WGSL `source`/);
        expect(lightingIssue3D({ type: "shader", source: HATCHING, ramp: "r.png" })).toMatch(/has no `ramp`/);
        expect(lightingIssue3D({ type: "shader", source: HATCHING, uniforms: { "a b": 1 } })).toMatch(/not a name/);
        expect(resolveLitMaterial3D({ lighting: { type: "shader", source: "" } as never }).lighting).toEqual({ type: "realistic" });
    });

    it("moves its numbers in a tween, and changes to another at the end", () => {
        expect(lerpLighting3D<LightingData3D>(hatched(2), hatched(4), 0.5)).toEqual(hatched(3));
        expect(lerpLighting3D<LightingData3D>(hatched(2), Lighting.toon(), 0.9)).toEqual(hatched(2));
        expect(lerpLighting3D<LightingData3D>(hatched(2), Lighting.toon(), 1)).toEqual(Lighting.toon());
        expect(lerpMaterial3D({ lighting: hatched(2) }, { lighting: hatched(4) }, 0.5)).toEqual({ lighting: hatched(3) });
    });

    it("leaves nothing of a material undrawn", () => {
        const { issues, lighting } = resolveLitMaterial3D({ coat: {}, layers: [{ material: { fill: "red" } }], lighting: hatched(1) });
        expect(issues).toEqual([]);
        expect(lighting).toEqual(hatched(1));
    });

    it("has what it reads loaded, a scene's and a material's", () => {
        const grid = Gpu.program({ textures: { dye: Gpu.grid([4, 4]) }, passes: [Gpu.kernel("@compute fn a() {}", { over: "dye" })] });
        const of = (name: string) => Lighting.shader(HATCHING, { textures: { paper: `${name}.png`, dye: grid.textures.dye } });
        const scene = new Scene3D().lighting(of("scene")).draw(new Graphics3D().box({ material: Mat.lit({ lighting: of("own") }) }).sphere({ material: Mat.shader("fn surface", { lighting: of("surface") }) }));
        const pictures: unknown[] = [];
        forEachTexture3D(scene, (t) => void pictures.push(t));
        expect(pictures.sort()).toEqual(["own.png", "scene.png", "surface.png"]);
        let programs = 0;
        forEachProgram3D(scene, () => void programs++);
        expect(programs).toBeGreaterThan(0);
    });

    it("is a look by its source, whatever its numbers", () => {
        const looks = (spacing: number, material = Mat.lit({ fill: "red" })) => looksOf3D(new Scene3D().lighting(hatched(spacing)).draw(new Graphics3D().box({ material }).sphere({ material })));
        expect(looks(1)).toEqual(looks(2));
        expect(looks(1)).toHaveLength(1);
        expect(looks(1)[0]).toMatchObject({ material: { lighting: { type: "shader", source: HATCHING } } });
        expect(looks(1, Mat.lit({ coat: {} }))).not.toEqual(looks(1));
        expect(looks(1, Mat.shader("fn surface") as never)[0]).toMatchObject({ material: { type: "surface", lighting: { source: HATCHING } } });
    });
});
