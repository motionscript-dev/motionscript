import { Env, Fog, Geo, Graphics3D, Light, Lighting, Mat, Post, Scene3D, Solid, type LightData3D, type Material3D } from "@motionscript/core";
import { afterAll, describe, expect, it } from "vitest";
import { adapter, lab, linear, most, picture, SIZE } from "./lab.js";

const LIGHT = "fn light(in: LightIn) -> Light", SHADOW = "fn shadow(in: ShadowIn) -> vec3f";
const SAME = `${LIGHT} { return new_light(in); }`, LEFT = `${SHADOW} { return vec3f(in.lit); }`;

describe.skipIf(!adapter)("a light shader", () => {
    const one = adapter ? lab() : null!;
    afterAll(() => one?.free());
    /** A wall that faces the camera, two metres on a side, and what stands before it. */
    const wall = (material: Material3D = Mat.lit({ roughness: 1 })) => new Graphics3D().plane({ width: 2, height: 2, material });
    const lit = (light: LightData3D, g = wall()) => one.front(g).light(light);
    const at = (px: Uint8Array, x: number, y: number) => {
        const i = (Math.floor(y * SIZE) * SIZE + Math.floor(x * SIZE)) * 4;
        return [...px.subarray(i, i + 3)].map(linear);
    };
    const place = { position: [1, 1, 3], target: [0, 0, 0], angle: 25, penumbra: 0.5, intensity: 0.5 } as const;
    const post = (g: Graphics3D) => g.box({ width: 0.3, height: 0.3, depth: 0.1, position: [0, 0, 0.8] });

    it("gives what a spot, or a sun, does until it says otherwise", async () => {
        const stage = (light: LightData3D) => lit(light, post(wall())).shadows();
        const spot = await one.draw(stage({ type: "spot", ...place, color: "#ffcc88" }));
        expect(most(await one.draw(stage(Light.shader(`${SAME}\n${LEFT}`, { ...place, color: "#ffcc88" }))), spot)).toBeLessThanOrEqual(1);
        const sun = { orbit: 70, elevation: 30, intensity: 0.5 };
        const far = await one.draw(stage({ type: "sun", ...sun }));
        expect(most(await one.draw(stage(Light.shader(`${SAME}\n${LEFT}`, sun))), far)).toBeLessThanOrEqual(1);
        // A lamp a metre off is as bright as one aimed there, whatever the angle.
        const every = await one.draw(lit(Light.shader(SAME, { position: [0, 0, 1], angle: 180, intensity: 0.5 })));
        expect(most(every, await one.draw(lit({ type: "lamp", position: [0, 0, 1], intensity: 0.5 })))).toBeLessThanOrEqual(1);
        expect(one.issues()).toEqual([]);
    });

    it("has a shape, a colour and a falloff of its own", async () => {
        const slide = Light.shader(`${LIGHT} { var l = new_light(in); let on = in.local.xy / in.local.z; l.color = select(vec3f(0.0, 0.0, 0.5), vec3f(0.5, 0.0, 0.0), on.x > 0.0); return l; }`, { position: [0, 0, 4], angle: 40 });
        const px = await one.draw(lit(slide));
        // Its right is on the left of who faces it, and here both look the same way.
        expect(at(px, 0.75, 0.5)[0]).toBeCloseTo(0.5, 1);
        expect(at(px, 0.25, 0.5)[2]).toBeCloseTo(0.5, 1);
        expect(at(px, 0.25, 0.5)[0]).toBeCloseTo(0, 2);
    });

    it("moves by its uniforms, and compiles nothing for it", async () => {
        const source = `struct Params { cut: f32 }\n${LIGHT} { var l = new_light(in); l.color = vec3f(step(u.cut, in.world.x) * 0.5); return l; }`;
        const cut = (cut: number, more: object = {}) => Light.shader(source, { position: [0, 0, 4], uniforms: { cut }, ...more });
        expect(at(await one.draw(lit(cut(0.6))), 0.7, 0.5)[0]).toBeCloseTo(0, 2);
        const made = one.stats().pipelines3d;
        expect(at(await one.draw(lit(cut(0))), 0.7, 0.5)[0]).toBeCloseTo(0.5, 1);
        // Two of one source are one program, each with values of its own.
        const two = await one.draw(lit(cut(0)).light(cut(0.6)));
        expect([at(two, 0.7, 0.5)[0], at(two, 0.9, 0.5)[0]].map((v) => Math.round(v! * 10) / 10)).toEqual([0.5, 1]);
        expect(one.stats().pipelines3d).toBe(made);
    });

    it("says what a shadow looks like, its own or another light's", async () => {
        const violet = `${SHADOW} { return mix(vec3f(0.5, 0.0, 1.0), vec3f(1.0), in.lit); }`;
        const sun = { type: "sun", orbit: 90, elevation: 0, intensity: 0.5 } as const;
        for (const [name, light] of Object.entries({
            "a sun's": { ...sun, shadow: Light.shader(violet) },
            "its own": Light.shader(violet, { orbit: 90, elevation: 0, intensity: 0.5 }),
            "a soft box's": { type: "softBox", position: [0, 0, 8], width: 0.1, height: 0.1, intensity: 0.5, shadow: Light.shader(violet) },
        } satisfies Record<string, LightData3D>)) {
            // Seen from the side, past what casts it.
            const scene = new Scene3D().orthographic({ position: [6, 0, 6], target: [0, 0, 0], frustumHeight: 2 }).tone({ mapping: null }).draw(post(wall())).light(light).shadows();
            const px = await one.draw(scene), [r, g, b] = at(px, 0.5, 0.5);
            expect(r!, name).toBeCloseTo(0.25, 1);
            expect(g!, name).toBeCloseTo(0, 1);
            expect(b!, name).toBeCloseTo(0.5, 1);
        }
        expect(one.issues()).toEqual([]);
        await one.draw(lit({ ...sun, shadow: Light.shader(SAME) }));
        expect(one.issues()).toEqual([expect.objectContaining({ kind: "data", message: expect.stringContaining("fn shadow") })]);
    });

    it("lights all that is lit: toon, surfaces, an author's lighting, and what asks for the main light", async () => {
        const red = Light.shader(`${LIGHT} { var l = new_light(in); l.color = vec3f(0.5, 0.0, 0.0); return l; }`, { orbit: 90, elevation: 0 });
        const respond = Lighting.shader("fn respond(in: SurfaceIn, s: Surface, l: Light) -> vec3f { return l.color * l.shadow; }");
        const cases: Record<string, Material3D> = {
            toon: Mat.lit({ lighting: Lighting.toon() }), "a surface": Mat.shader("fn surface(in: SurfaceIn) -> Surface { return new_surface(in); }"),
            "a lighting": Mat.lit({ lighting: respond }), "a final colour": Mat.shader("fn shade(in: SurfaceIn) -> vec4f { return vec4f(main_light(in).color, 1.0); }"),
        };
        for (const [name, material] of Object.entries(cases)) {
            const [r, g] = at(await one.draw(lit(red, wall(material))), 0.5, 0.5);
            expect(r!, name).toBeCloseTo(0.5, 1);
            expect(g!, name).toBeCloseTo(0, 2);
        }
        const unlit = await one.draw(lit(red, wall(Mat.lit({ lighting: Lighting.unlit() }))));
        expect(at(unlit, 0.5, 0.5)[1]).toBeCloseTo(1, 2);
        // And the air it goes through.
        const fog = Fog.volume("fn medium(in: VolumeIn) -> Medium { var m = new_medium(in); m.density = 0.1; return m; }", { reach: 20 });
        const [r, g] = at(await one.draw(one.front(new Graphics3D()).light(red).fog(fog)), 0.5, 0.5);
        expect(r!).toBeGreaterThan(0.1);
        expect(g!).toBeCloseTo(0, 2);
        expect(one.issues()).toEqual([]);
    });

    it("that is wrong says where, and gives no light", async () => {
        const wrong = Light.shader(`${LIGHT} {\n    return new_ligth(in);\n}`, place);
        const without = await one.draw(one.front(wall()));
        expect(await one.draw(lit(wrong))).toEqual(without);
        expect(one.issues()).toEqual([expect.objectContaining({ kind: "shader", lacks: "detail", message: expect.stringMatching(/line 2:\d+.*new_ligth/s) })]);
    });

    it("is compiled with its pipelines before a frame draws with it", { timeout: 600_000 }, async () => {
        const body = Solid.sphere({ radius: 0.4, segments: 24 }), floor = Solid.box({ width: 4, height: 0.1, depth: 4 });
        const slide = picture(2, () => [255, 0, 0]);
        const stage = (material: Material3D, name: string, more: (s: Scene3D) => Scene3D) => more(new Scene3D().perspective({ position: [0, 2, 4], target: [0, 0, 0], fov: 40 })
            .light(Light.shader(`// ${name}\nstruct Params { a: f32 }\n${LIGHT} { var l = new_light(in); l.color *= sample_slide(in.local.xy).rgb * u.a; return l; }`, { position: [1, 3, 2], uniforms: { a: 1 }, textures: { slide } }))
            .light({ type: "sun", orbit: 30, elevation: 40, shadow: Light.shader(`// ${name}\n${LEFT}`) }).shadows()
            .draw(new Graphics3D().mesh(floor, { material: Mat.lit({ fill: "#888888" }), position: [0, -0.5, 0] }).mesh(body, { material }).scatter({ on: floor, density: 4, things: { geometry: Geo.grass({ height: 0.2 }), material: Mat.lit({ faces: "both" }) } })));
        const surface = "fn surface(in: SurfaceIn) -> Surface { var s = new_surface(in); s.color = vec3f(0.2, 0.5, 0.9); return s; }";
        const as = (s: Scene3D) => s;
        const cases: Record<string, [Material3D, (s: Scene3D) => Scene3D]> = {
            "on what is plain": [Mat.lit(), as],
            "in glass, under a coat": [Mat.lit({ glass: {}, coat: {} }), as],
            "in wax": [Mat.lit({ subsurface: { radius: 0.2 } }), as],
            "beside an author's lighting and surface": [Mat.shader(surface, { lighting: Lighting.shader("fn bounce(in: SurfaceIn, s: Surface, around: vec3f) -> vec3f { return around; }") }), as],
            "on bare ground, with light off it": [Mat.lit(), (s) => s.ground(-0.4).indirect({}).environment(Env.studio())],
            "beside reflections": [Mat.lit({ roughness: 0.1 }), (s) => s.post([Post.ssr()])],
        };
        for (const [name, [material, more]] of Object.entries(cases)) {
            const scene = stage(material, name, more);
            await one.ahead(scene);
            const made = one.stats().pipelines3d!;
            await one.draw(scene);
            expect(one.stats().pipelines3d, name).toBe(made);
            expect(one.issues(), name).toEqual([]);
        }
    });
});
