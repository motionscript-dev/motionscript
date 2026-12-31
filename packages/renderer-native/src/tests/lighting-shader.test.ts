import { Geo, Graphics3D, Lighting, Mask, Mat, Post, Scene3D, Solid, type LightingData3D, type Material3D } from "@motionscript/core";
import { afterAll, describe, expect, it } from "vitest";
import { adapter, grey, lab, linear, picture, SIZE } from "./lab.js";

const RESPOND = "fn respond(in: SurfaceIn, s: Surface, l: Light) -> vec3f";
const BOUNCE = "fn bounce(in: SurfaceIn, s: Surface, around: vec3f) -> vec3f";
const ALL = "fn lighting(in: SurfaceIn, s: Surface, around: vec3f) -> vec3f";
const DARK = `${BOUNCE} { return vec3f(0.0); }`;
const stripes = picture(8, (x) => (x % 2 ? [255, 255, 255] : [0, 0, 0]));

describe.skipIf(!adapter)("a lighting shader", () => {
    const one = adapter ? lab() : null!;
    afterAll(() => one?.free());
    const ball = (material: Material3D) => new Graphics3D().sphere({ radius: 0.9, segments: 64, material });
    const sun = { type: "sun", orbit: 90, elevation: 0, intensity: 0.5 } as const;
    const lit = (material: Material3D, lighting: LightingData3D | null = null) => one.front(ball(material)).light(sun).lighting(lighting);
    /** The linear colour in the middle of `scene`. */
    const middle = async (scene: Scene3D) => {
        const px = await one.draw(scene), at = (SIZE / 2) * (SIZE + 1) * 4;
        return [...px.subarray(at, at + 3)].map(linear);
    };
    const near = (is: readonly number[], should: readonly number[]) => is.forEach((v, i) => expect(v).toBeCloseTo(should[i]!, 1.8));

    it("says what goes back of each light, whose colour is that of white in it", async () => {
        const half = Lighting.shader(`${RESPOND} { return s.color * l.color * l.shadow * dot(s.normal, l.direction); }`);
        near(await middle(lit(Mat.lit({ fill: [0.5, 1, 1, 1] }), half)), [linear(127.5) / 2, 0.5, 0.5]);
        near(await middle(lit(Mat.lit(), half).light({ ...sun, color: "#ff0000", intensity: 0.25 })), [0.75, 0.5, 0.5]);
        expect(one.issues()).toEqual([]);
    });

    it("says what goes back of the light from all around, white where it is 1", async () => {
        const tinted = Lighting.shader(`${BOUNCE} { return s.color * around * vec3f(1.0, 0.5, 0.0); }`);
        near(await middle(one.front(ball(Mat.lit()), grey(0.5)).lighting(tinted)), [0.5, 0.25, 0]);
        // Of the lights it says nothing, so they are as they were.
        const with_ = async (lighting: LightingData3D | null) => middle(lit(Mat.lit(), lighting));
        near(await with_(tinted), await with_(null));
    });

    it("or all of it, light by light", async () => {
        const count = Lighting.shader(`${ALL} { var c = around; for (var i = 0u; i < light_count(); i++) { c += light_here(i).color * light_here(i).shadow * vec3f(0.5, 1.0, 0.0); } return c; }`);
        near(await middle(one.front(ball(Mat.lit()), grey(0.25)).lighting(count).light(sun).light({ ...sun, orbit: 0, intensity: 0.25 })), [0.625, 1, 0.25]);
    });

    it("keeps shadows, layers, pictures, coats and glass", async () => {
        const shown = Lighting.shader(`${RESPOND} { return s.color * l.color * 2.0 * l.shadow; }\n${DARK}`);
        near(await middle(lit(Mat.lit({ layers: [{ material: { fill: "#00ff00" } }] }), shown)), [0, 1, 0]);
        near(await middle(lit(Mat.lit({ maps: { color: picture(1, () => [255, 0, 0]) } }), shown)), [1, 0, 0]);
        // A wall between it and its light.
        const walled = (g: Graphics3D) => one.front(g).light({ ...sun, orbit: 60 }).shadows({ quality: "medium" }).lighting(shown);
        const wall = ball(Mat.lit()).box({ width: 0.4, height: 3, depth: 3, position: [1.5, 0, 2.5], material: Mat.lit() });
        expect((await middle(walled(ball(Mat.lit()))))[0]).toBeGreaterThan(0.9);
        near(await middle(walled(wall)), [0, 0, 0]);
        const nothing = Lighting.shader(`${RESPOND} { return vec3f(0.0); }\n${DARK}`);
        near(await middle(lit(Mat.lit(), nothing)), [0, 0, 0]);
        expect((await middle(lit(Mat.lit({ coat: { roughness: 0.4 } }), nothing)))[0]).toBeGreaterThan(0.02);
        const behind = new Graphics3D().plane({ width: 4, height: 4, position: [0, 0, -2], material: Mat.lit({ lighting: Lighting.unlit(), fill: "#0000ff" }) }).sphere({ radius: 0.9, material: Mat.lit({ glass: {}, roughness: 0 }) });
        expect((await middle(one.front(behind).light(sun).lighting(nothing)))[2]).toBeGreaterThan(0.7);
        expect(one.issues()).toEqual([]);
    });

    it("is a material's own, or the scene's", async () => {
        const of = (c: string) => Lighting.shader(`${ALL} { return ${c}; }`), red = of("vec3f(1.0, 0.0, 0.0)"), blue = of("vec3f(0.0, 0.0, 1.0)");
        near(await middle(lit(Mat.lit(), red)), [1, 0, 0]);
        near(await middle(lit(Mat.lit({ lighting: blue }), red)), [0, 0, 1]);
        const surface = "fn surface(in: SurfaceIn) -> Surface { var s = new_surface(in); s.color = vec3f(0.0); return s; }";
        near(await middle(lit(Mat.shader(surface), red)), [1, 0, 0]);
        near(await middle(lit(Mat.shader(surface, { lighting: blue }), red)), [0, 0, 1]);
        // A final colour takes no light.
        near(await middle(lit(Mat.shader("fn shade(in: SurfaceIn) -> vec4f { return vec4f(0.0, 1.0, 0.0, 1.0); }"), red)), [0, 1, 0]);
    });

    it("reads numbers and pictures of its own, beside a surface's of the same names", async () => {
        const inputs = (r: number) => ({ uniforms: { tint: [r, 0.5, 0] }, textures: { bands: stripes } });
        const source = `struct Params { tint: vec3f }\nfn way(uv: vec2f) -> vec3f { return u.tint * step(-1.0, sample_bands(uv).r); }`;
        const lighting = (r: number) => Lighting.shader(`${source}\n${ALL} { return s.color + way(in.uv); }`, inputs(r));
        const surface = Mat.shader(`${source}\nfn surface(in: SurfaceIn) -> Surface { var s = new_surface(in); s.color = way(in.uv).brg; return s; }`, inputs(0.25));
        near(await middle(lit(surface, lighting(0.5))), [0.5, 0.75, 0.5]);
        const made = one.stats().pipelines3d;
        near(await middle(lit(surface, lighting(1))), [1, 0.75, 0.5]);
        expect(one.stats().pipelines3d).toBe(made);
        expect(one.issues()).toEqual([]);
    });

    it("that is wrong says where, and its scene is lit as it would be without", async () => {
        const wrong = Lighting.shader(`${RESPOND} {\n    return s.colour;\n}`);
        const ours = await one.draw(lit(Mat.lit({ fill: "#cc8844" })));
        expect(await one.draw(lit(Mat.lit({ fill: "#cc8844" }), wrong))).toEqual(ours);
        expect(one.issues()).toEqual([expect.objectContaining({ kind: "shader", lacks: "detail", message: expect.stringMatching(/line 2:\d+.*colour/s) })]);
    });

    it("is compiled with its pipelines before a frame draws with it", { timeout: 180_000 }, async () => {
        const body = Solid.sphere({ radius: 0.4, segments: 24 }), floor = Solid.box({ width: 4, height: 0.1, depth: 4 });
        const stage = (material: Material3D, lighting: LightingData3D | null, more: (s: Scene3D) => Scene3D = (s) => s) => more(new Scene3D().perspective({ position: [0, 2, 4], target: [0, 0, 0], fov: 40 })
            .light({ type: "sun", orbit: 30, elevation: 40, shadow: true }).shadows().lighting(lighting)
            .draw(new Graphics3D().mesh(floor, { material: Mat.lit({ fill: "#888888" }), position: [0, -0.5, 0] }).mesh(body, { material }).scatter({ on: floor, density: 4, things: { geometry: Geo.grass({ height: 0.2 }), material: Mat.lit({ faces: "both" }) } })));
        const surface = "fn surface(in: SurfaceIn) -> Surface { var s = new_surface(in); s.color = vec3f(0.2, 0.5, 0.9); return s; }";
        const cases: Record<string, [Material3D, ((s: Scene3D) => Scene3D)?]> = {
            "on what is plain": [Mat.lit()],
            "under a coat": [Mat.lit({ coat: {}, sheen: {} })],
            "in glass": [Mat.lit({ glass: {} })],
            "on layers": [Mat.lit({ layers: [{ mask: Mask.top(), material: { fill: "#ffffff" } }] })],
            "on a surface shader": [Mat.shader(surface)],
            "on a see-through one": [Mat.shader(surface, { transparent: true, depthWrite: false })],
            "with a picture": [Mat.lit({ maps: { color: stripes, normal: stripes } })],
            "beside reflections": [Mat.lit({ roughness: 0.1 }), (s) => s.post([Post.ssr()])],
        };
        for (const [name, [material, more]] of Object.entries(cases)) for (const [step, body] of [["respond", `${RESPOND} { return s.color * l.color; }`], ["all", `${ALL} { return s.color * around; }`]] as const) {
            await one.draw(stage(material, null, more));
            const scene = stage(material, Lighting.shader(`// ${name}\n${body}`), more);
            const before = one.stats().pipelines3d!;
            await one.ahead(scene);
            const made = one.stats().pipelines3d!;
            expect(made, `${name}, ${step}`).toBeGreaterThan(before);
            await one.draw(scene);
            expect(one.stats().pipelines3d, `${name}, ${step}`).toBe(made);
            expect(one.issues(), name).toEqual([]);
        }
    });
});
