import { Geo, Graphics3D, Lighting, Mask, Mat, Post, Scene3D, Solid, type LitMaterial3D, type Material3D } from "@motionscript/core";
import { afterAll, describe, expect, it } from "vitest";
import { adapter, grey, lab, most, picture, SIZE } from "./lab.js";

const FILL = "#c8553d", ROUGHNESS = 0.35;
/** What `Mat.lit({ fill: FILL, roughness: ROUGHNESS })` is, by an author. */
const SAME = `struct Params { fill: vec3f, roughness: f32 }
fn surface(in: SurfaceIn) -> Surface { var s = new_surface(in); s.color = to_linear(u.fill); s.roughness = u.roughness; return s; }`;
const spots = picture(8, (x, y) => ((x >> 1) + (y >> 1)) % 2 ? [255, 255, 255] : [0, 0, 0]);

/** Everything a surface may have over it and in it. */
const OVER: Record<string, Omit<LitMaterial3D, "type">> = {
    "a coat": { coat: { roughness: 0.1 } },
    "sheen": { sheen: { color: "#88aaff", roughness: 0.4 } },
    "glass": { glass: { thickness: 0.3, tint: "#ffeecc" } },
    "a brush": { brushed: { angle: 30 } },
    "a brush by a picture": { brushed: { map: spots } },
    "a film": { film: { thickness: 420 } },
    "light inside": { subsurface: { color: "#ff6644", radius: 1 } },
    "a layer": { layers: [{ material: { fill: "#2244ff", metalness: 1 }, mask: Mask.noise({ scale: 4 }) }] },
    "a layer with all of it": { layers: [{ material: { fill: "#ffffff", coat: {}, sheen: {}, brushed: {}, maps: { normal: spots, size: 0.2 } }, mask: Mask.noise({ scale: 3 }) }] },
    "worn edges": { layers: [{ material: { fill: "#eeeeee" }, mask: Mask.edges({ width: 0.1 }) }, { material: { fill: "#446622" }, mask: Mask.top() }] },
    "holes between layers": { strength: 0, layers: [{ material: { fill: "#ffcc00" }, mask: Mask.noise({ scale: 5 }) }] },
    "another index and less of its surroundings": { ior: 2.2, environment: 0.4 },
};

describe.skipIf(!adapter)("an author's surface", () => {
    const one = adapter ? lab() : null!;
    afterAll(() => one?.free());
    const body = Solid.box({ width: 1.2, height: 1.2, depth: 1.2 });
    const stage = (material: Material3D, more: (s: Scene3D) => Scene3D = (s) => s) => more(new Scene3D().perspective({ position: [1.6, 1.8, 3], target: [0, 0, 0], fov: 40 })
        .environment(grey(0.5)).light({ type: "sun", orbit: 30, elevation: 40, shadow: true }).shadows()
        .draw(new Graphics3D().mesh(body, { material })));
    const own = (over: Omit<LitMaterial3D, "type">, source = SAME) => Mat.shader(source, { uniforms: { fill: [200 / 255, 85 / 255, 61 / 255], roughness: ROUGHNESS }, ...over as object });

    it("takes over it and into it what a lit material does, and draws the same", { timeout: 120_000 }, async () => {
        const bare = await one.draw(stage(own({})));
        for (const [name, over] of Object.entries(OVER)) {
            const lit = Mat.lit({ fill: FILL, roughness: ROUGHNESS, ...over });
            for (const [where, more] of [["", undefined], [", in indirect light", (s: Scene3D) => s.indirect({ bounce: 1 })]] as const) {
                const by = (await one.draw(stage(own(over), more))).slice();
                if (!more) expect(most(by, bare), name).toBeGreaterThan(5);
                expect(most(by, await one.draw(stage(lit, more))), name + where).toBeLessThanOrEqual(2);
            }
            expect(one.issues(), name).toEqual([]);
        }
    });

    it("mirrors the scene in its own plane as a lit one, and still for its shader to read", async () => {
        const scene = (material: Material3D) => new Scene3D().perspective({ position: [0, 1.5, 3], target: [0, 0.3, 0], fov: 40 }).environment(grey(0.5))
            .draw(new Graphics3D().plane({ width: 4, height: 4, rotation: [-90, 0, 0], material }).box({ width: 0.6, height: 0.6, depth: 0.6, position: [0, 0.5, 0], material: Mat.lit({ lighting: Lighting.unlit(), fill: "#00ff00" }) }));
        const mirrored = (await one.draw(scene(own({ mirror: {} })))).slice();
        expect(most(mirrored, await one.draw(scene(own({}))))).toBeGreaterThan(20);
        expect(most(mirrored, await one.draw(scene(Mat.lit({ fill: FILL, roughness: ROUGHNESS, mirror: {} }))))).toBeLessThanOrEqual(2);
        const read = Mat.shader("fn shade(in: SurfaceIn) -> vec4f { return vec4f(reflection(in.screen).rgb, 1.0); }", { mirror: true });
        const px = await one.draw(scene(read)), at = (Math.round(SIZE * 0.72) * SIZE + SIZE / 2) * 4;
        expect(px[at + 1]!).toBeGreaterThan(px[at]! + 40);
        expect(one.issues()).toEqual([]);
    });

    it("says so where a final colour has something over it", async () => {
        const shade = "fn shade(in: SurfaceIn) -> vec4f { return vec4f(1.0, 0.0, 0.0, 1.0); }";
        const plain = (await one.draw(stage(Mat.shader(shade)))).slice();
        expect(most(plain, await one.draw(stage(Mat.shader(shade, { coat: {}, layers: [{ material: { fill: "#ffffff" } }] }))))).toBe(0);
        expect(one.issues().map((i) => i.message).join()).toMatch(/`coat`, `layers`: a `fn shade` is a surface's final colour.*`fn surface`/);
    });

    it("is compiled with its pipelines before a frame draws with it", { timeout: 180_000 }, async () => {
        const each: [string, Omit<LitMaterial3D, "type">, ((s: Scene3D) => Scene3D)?][] = [...Object.entries(OVER), ["reflections", { sheen: {}, coat: {} }, (s) => s.post([Post.ssr()])]];
        const lawn = (s: Scene3D) => s.draw(new Graphics3D().scatter({ on: body, density: 4, things: { geometry: Geo.grass({ height: 0.2 }), material: Mat.lit({ faces: "both" }) } }));
        for (const [name, over, more = (s: Scene3D) => s] of each) {
            const scene = lawn(stage(own(over, `// ${name}\n${SAME}`), more));
            await one.draw(lawn(stage(Mat.lit(), more)));
            const before = one.stats().pipelines3d!;
            await one.ahead(scene);
            const made = one.stats().pipelines3d!;
            expect(made, name).toBeGreaterThan(before);
            await one.draw(scene);
            expect(one.stats().pipelines3d, name).toBe(made);
            expect(one.issues(), name).toEqual([]);
        }
    });

    it("may stand beside a lighting of its author's", async () => {
        const flat = Lighting.shader("fn respond(in: SurfaceIn, s: Surface, l: Light) -> vec3f { return s.color * l.color * l.shadow; }");
        const brushed = { brushed: { map: spots }, layers: OVER["worn edges"]!.layers, lighting: flat };
        const by = (await one.draw(stage(own(brushed)))).slice();
        expect(most(by, await one.draw(stage(Mat.lit({ fill: FILL, roughness: ROUGHNESS, ...brushed }))))).toBeLessThanOrEqual(2);
        expect(one.issues()).toEqual([]);
    });
});
