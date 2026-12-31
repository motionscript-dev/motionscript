import { Buf, Env, Fog, Graphics3D, Light, Lighting, Mask, Mat, Post, Scene3D, Solid, type Material3D } from "@motionscript/core";
import { afterAll, describe, expect, it } from "vitest";
import { adapter, grey, lab, linear, most, type Rgb } from "./lab.js";

/** `trace(origin, dir)` in every script that may call it: what it says of what a ray meets, and that only those who call it pay for it. */

const at = (px: Uint8Array, u: number, v: number, size = Math.sqrt(px.length / 4)): Rgb => {
    const i = (Math.floor(v * size) * size + Math.floor(u * size)) * 4;
    return [linear(px[i]!), linear(px[i + 1]!), linear(px[i + 2]!)];
};
const near = (got: Rgb, want: Rgb, what?: string) => got.forEach((v, i) => expect(Math.abs(v - want[i]!), `${what ?? ""} ${got} for ${want}`).toBeLessThan(0.012));
const shade = (body: string, functions = "") => Mat.shader(`${functions}\nfn shade(in: SurfaceIn) -> vec4f { ${body} }`);
const flat = (g: Graphics3D) => new Scene3D().perspective({ position: [0, 0, 0], target: [0, 0, -2], fov: 60 }).tone({ mapping: null }).indirect(false).environment(null).draw(g);
/** A wall ahead that asks what is straight behind the camera. */
const wall = (material: Material3D) => new Graphics3D().box({ width: 6, height: 6, depth: 0.1, position: [0, 0, -2.05], material });
const glow = (color: string) => Mat.lit({ fill: "#000000", emission: color });

describe.skipIf(!adapter)("a script's own rays", () => {
    const one = adapter ? lab() : null!;
    afterAll(() => one?.free());
    const drawn = async (scene: Scene3D, issues: unknown[] = []) => {
        const px = await one.draw(scene);
        expect(one.issues()).toEqual(issues);
        return px;
    };

    it("say what they meet, how far off, which way it faces and what colour it was given", async () => {
        const behind = (body: string) => wall(shade(`let r = trace(in.world, vec3f(0.0, 0.0, 2.0)); ${body}`))
            .box({ width: 2, height: 4, depth: 0.1, position: [-1, 0, 1.05], material: Mat.lit({ fill: "#bc8000" }) })
            .box({ width: 1, height: 4, depth: 0.1, position: [0.5, 0, 2.05], material: glow("#00bc00") });
        const color = await drawn(flat(behind("return vec4f(r.color + r.emission, 1.0);")));
        near(at(color, 0.3, 0.5), [0.503, 0.216, 0]);
        near(at(color, 0.6, 0.5), [0, 0.503, 0]);
        near(at(color, 0.95, 0.5), [0, 0, 0]);
        const told = await drawn(flat(behind("return vec4f(select(0.0, r.distance / 5.0, r.hit), r.position.z * 0.5, select(0.0, 0.5 - r.normal.z * 0.25, r.front), 1.0);")));
        near(at(told, 0.3, 0.5), [0.6, 0.5, 0.75]);
        near(at(told, 0.6, 0.5), [0.8, 1, 0.75]);
        expect(at(told, 0.95, 0.5)[0]).toBe(0);
    });

    it("leave the surface they start on, and meet the far side of it from inside", async () => {
        // Far from the origin, where places have fewer digits.
        for (const away of [0, 300]) {
            const ball = (body: string) => new Scene3D().perspective({ position: [away, 0, 3], target: [away, 0, 0], fov: 30 }).tone({ mapping: null }).indirect(false).environment(null)
                .draw(new Graphics3D().sphere({ radius: 0.7, position: [away, 0, 0], material: shade(body) }));
            const out = await drawn(ball("let r = trace(in.world, in.normal); let s = trace(in.world, normalize(cross(in.normal, vec3f(0.3, 1.0, 0.2))) + in.normal * 0.15); return vec4f(f32(r.hit), f32(s.hit && s.front), 1.0, 1.0);"));
            const lit = Array.from({ length: out.length / 4 }, (_, i) => i * 4).filter((i) => out[i + 2]! > 250);
            expect(lit.length).toBeGreaterThan(3000);
            expect(lit.filter((i) => out[i]! > 0 || out[i + 1]! > 0).length, `${away}`).toBe(0);
            // At the edges of its triangles too, where a pixel is asked beside them.
            const through = await drawn(ball("let r = trace(in.world, -in.normal); return vec4f(f32(r.front || r.distance < 1.2), 0.0, 1.0, 1.0);"));
            expect(lit.filter((i) => through[i]! > 0).length, `${away}`).toBe(0);
            near(at(await drawn(ball("let r = trace(in.world, -in.normal); return vec4f(r.distance * 0.5, f32(r.front), 0.0, 1.0);")), 0.5, 0.5), [0.7, 0, 0]);
        }
    });

    it("work in every script that is asked in the scene", async () => {
        const up = "vec3f(0.0, 1.0, 0.0)";
        // A floor from above, with a roof over its left half that the camera looks through under.
        const room = (floor: Material3D, more: (s: Scene3D) => Scene3D = (s) => s) => more(new Scene3D().perspective({ position: [0, 3, 0.01], target: [0, 0, 0], fov: 60 }).tone({ mapping: null }).indirect(false).environment(grey(0.5))
            .draw(new Graphics3D().box({ width: 6, height: 0.1, depth: 6, position: [0, -0.05, 0], material: floor }).box({ width: 4, height: 0.1, depth: 8, position: [-2, 5, 0], material: Mat.lit({ fill: "#ffffff" }) })));
        const white = Mat.lit({ fill: "#ffffff", roughness: 1, ior: 1 });
        const halves = async (name: string, scene: Scene3D) => {
            const px = await drawn(scene);
            const [left, right] = [at(px, 0.25, 0.5)[1], at(px, 0.75, 0.5)[1]];
            expect(left, `${name}: under the roof ${left}, beside it ${right}`).toBeLessThan(right * 0.7);
        };
        const open = `select(1.0, 0.2, trace(in.world, ${up}).hit)`;
        await halves("surface", room(Mat.shader(`fn surface(in: SurfaceIn) -> Surface { var s = new_surface(in); s.color *= ${open}; return s; }`)));
        const lighting = Lighting.shader(`fn bounce(in: SurfaceIn, s: Surface, around: vec3f) -> vec3f { return s.color * around * ${open}; }`);
        await halves("lighting", room(Mat.lit({ fill: "#ffffff", lighting })));
        await halves("lighting of a script's surface", room(Mat.shader("fn trace_of(x: f32) -> f32 { return x; }\nfn surface(in: SurfaceIn) -> Surface { return new_surface(in); }", { lighting })));
        const sun = { orbit: 0, elevation: 90, intensity: 1 };
        await halves("light", room(white, (s) => s.environment(null).light(Light.shader(`fn light(in: LightIn) -> Light { var l = new_light(in); if (trace(in.world, l.direction).hit) { l.color *= 0.0; } return l; }`, sun))));
        await halves("mask", room(Mat.lit({ fill: "#ffffff", layers: [{ mask: Mask.shader(`fn mask(in: SurfaceIn) -> f32 { return f32(trace(in.world, ${up}).hit); }`), material: { fill: "#000000" } }] } as never)));
        await halves("post", room(white, (s) => s.post([Post.shader(`fn post(in: PostIn) -> vec4f { let p = vec3f((in.uv.x - 0.5) * 3.0, 1.0, (in.uv.y - 0.5) * 3.0); return vec4f(in.color.rgb * select(1.0, 0.2, trace(p, ${up}).hit), 1.0); }`)])));
        await halves("fog", room(Mat.lit({ fill: "#000000" }), (s) => s.fog(Fog.volume(`fn medium(in: VolumeIn) -> Medium { var m = new_medium(in); m.density = 0.2; m.emission = vec3f(${open}); return m; }`, { steps: 8 } as never))));
    });

    it("go by what is drawn: cut away, moved, copied and coloured by its vertices", async () => {
        const asks = shade("let r = trace(in.world, vec3f(0.0, 0.0, 1.0)); return vec4f(select(vec3f(0.0, 0.0, 1.0), r.color, r.hit), 1.0);");
        const red = "fn surface(in: SurfaceIn) -> Surface { return new_surface(in); }";
        const board = Solid.plane({ width: 1.6, height: 1.6 });
        const cut = await drawn(flat(wall(asks).mesh(board, { position: [0, 0, 1], material: Mat.shader("fn surface(in: SurfaceIn) -> Surface { if (in.uv.x > 0.5) { discard; } return new_surface(in); }", { faces: "both" } as never) })));
        near(at(cut, 0.4, 0.5), [1, 1, 1], "left of the cut");
        near(at(cut, 0.6, 0.5), [0, 0, 1], "right of it");
        const moved = await drawn(flat(wall(asks).mesh(board, { position: [0, 0, 1], material: Mat.shader(`fn vertex(in: VertexIn) -> Vertex { var v = new_vertex(in); v.position.x += 1.0; return v; }\n${red}`, { reach: 1, faces: "both" } as never) })));
        near(at(moved, 0.4, 0.5), [0, 0, 1], "where it was");
        near(at(moved, 0.7, 0.5), [1, 1, 1], "where it is");
        const copied = await drawn(flat(wall(asks).instances(Solid.box({ width: 0.8, height: 0.8, depth: 0.8 }), { instances: [{ position: [-0.6, 0, 1.5] }, { position: [0.6, 0, 1.5] }], colors: ["#ff0000", "#00ff00"], material: Mat.lit({ fill: "#ffffff" }) })));
        near(at(copied, 0.36, 0.5), [1, 0, 0], "the first copy");
        near(at(copied, 0.64, 0.5), [0, 1, 0], "the second");
    });

    it("are seen in mirrors, and are one picture however a frame was reached", async () => {
        const asks = shade("let r = trace(in.world, vec3f(0.0, 1.0, 0.0)); return vec4f(select(vec3f(0.0, 0.0, 1.0), r.emission, r.hit), 1.0);");
        const scene = (x: number) => new Scene3D().perspective({ position: [0, 0, 0], target: [0, 0, -2], fov: 60 }).tone({ mapping: null }).indirect(false).environment(null).post([Post.ssr({ rays: true })])
            .draw(wall(Mat.lit({ fill: "#ffffff", metalness: 1, roughness: 0 })).box({ width: 4, height: 4, depth: 0.1, position: [0, 0, 1], material: asks }).box({ width: 2, height: 0.1, depth: 2, position: [x - 1, 4, 1], material: glow("#ff0000") })
                .mesh(Solid.sphere({ radius: 0.2 }), { position: [0, -5, 0], material: Mat.shader("fn vertex(in: VertexIn) -> Vertex { return new_vertex(in); }", { reach: 0.1 }) }));
        const first = await drawn(scene(0));
        near(at(first, 0.4, 0.5), [1, 0, 0]);
        near(at(first, 0.6, 0.5), [0, 0, 1]);
        await drawn(scene(0.7));
        expect(most(first, await drawn(scene(0)))).toBe(0);
    });

    it("cost nothing where no script sends any", async () => {
        const moving = (g: Graphics3D) => flat(g.mesh(Solid.sphere({ radius: 0.2 }), { position: [0, 0, 1], material: Mat.shader("fn vertex(in: VertexIn) -> Vertex { return new_vertex(in); }", { reach: 0.1 }) }));
        const stood = async (material: Material3D) => {
            await drawn(moving(wall(material)));
            return one.passes().some((p) => p.includes("stand") || p.includes("stood"));
        };
        expect(await stood(shade("let r = trace(in.world, vec3f(0.0, 0.0, 1.0)); return vec4f(f32(r.hit));"))).toBe(true);
        // A function and a word of the author's own.
        expect(await stood(shade("let r = trace(in.world); return vec4f(r);", "fn trace(p: vec3f) -> f32 { return p.x; }"))).toBe(false);
        expect(await stood(shade("let trace = in.world; return vec4f(trace, 1.0);"))).toBe(false);
    });

    it("are one picture, whether a frame is drawn in tiles or whole", async () => {
        const large = lab(900);
        const wax = Mat.shader("fn surface(in: SurfaceIn) -> Surface { var s = new_surface(in); let r = trace(in.world, -in.normal); s.emission = vec3f(0.2, 0.05, 0.0) * exp(-r.distance * 3.0); return s; }", { transparent: false });
        const g = new Graphics3D()
            .plane({ width: 6, height: 6, rotation: [-90, 0, 0], position: [0, -1, 0], material: Mat.lit({ fill: "#8899aa", roughness: 0.1 }) })
            .sphere({ radius: 0.7, position: [-0.8, 0, 0], material: wax })
            .box({ width: 1, height: 1.4, depth: 0.2, position: [0.7, 0, 0.6], material: Mat.lit({ fill: "#ffffff", roughness: 0, glass: { amount: 1, thickness: 0.2 } } as never) })
            .box({ width: 0.8, height: 0.8, depth: 0.8, position: [0.6, -0.4, -0.8], material: Mat.lit({ fill: "#cc4422", opacity: 0.6 }) });
        const dim = Post.shader("fn post(in: PostIn) -> vec4f { let r = trace(vec3f(in.uv.x * 3.0 - 1.5, 3.0, in.uv.y * 3.0 - 1.5), vec3f(0.0, -1.0, 0.0)); return vec4f(in.color.rgb * (0.7 + 0.3 * f32(r.distance < 3.5)), in.color.a); }");
        const scene = () => new Scene3D().perspective({ position: [1, 1, 4], target: [0, 0, 0], fov: 45 }).light({ type: "sun", elevation: 40, orbit: 30, shadow: true }).shadows().post([Post.ssr(), dim]).draw(g);
        const first = (await large.draw(scene())).slice();
        const tiles = large.passes();
        if (tiles.length) expect(["r3d-scene", "r3d-readers", "r3d-post"].map((name) => tiles.filter((p) => p.includes(name.slice(4))).length >= 2)).toEqual([true, true, true]);
        for (let k = 0; k < 2; k++) expect(Buffer.compare(first, await large.draw(scene()))).toBe(0);
        // Quick enough by now, but on a GPU made of software.
        if (tiles.length) expect(large.passes().length).toBeLessThanOrEqual(tiles.length);
        expect(large.issues()).toEqual([]);
        large.free();
    });

    it("leave room for a script's own buffers, and say where there is none", async () => {
        const buffers = Object.fromEntries(["a", "b", "c", "d"].map((name) => [name, Buf.compute(`struct Element { value: f32 }\nfn element(i: u32, time: f32) -> Element { return Element(0.25); } // ${name}`, { count: 4 })]));
        const reads = (n: number, ray = "trace(in.world, vec3f(0.0, 0.0, 1.0)).color.x") => {
            const own = Object.entries(buffers).slice(0, n);
            return Mat.shader(`fn shade(in: SurfaceIn) -> vec4f { return vec4f(vec3f(${own.map(([name]) => `${name}[1].value`).join(" + ")} + ${ray}), 1.0); }`, { buffers: Object.fromEntries(own) });
        };
        near(at(await drawn(flat(wall(reads(3)))), 0.5, 0.5), [0.75, 0.75, 0.75]);
        const said = async (scene: Scene3D) => { await one.draw(scene); return one.issues().map((i) => (i as { message: string }).message).join("\n"); };
        expect(await said(flat(wall(reads(4))))).toContain("read 4 buffers, and beside the renderer's own there is room for 3 here");
        const mirror = Mat.lit({ fill: "#ffffff", metalness: 1, roughness: 0 });
        expect(await said(flat(wall(mirror).box({ position: [0, 0, 1], material: reads(3, "0.0") })).post([Post.ssr({ rays: true })]))).toContain("room for 2 here, so rays");
    });

    it("are refused where a vertex moves and in a sky, which say so", async () => {
        const said = async (scene: Scene3D) => { await one.draw(scene); return one.issues().map((i) => (i as { message: string }).message).join("\n"); };
        expect(await said(flat(wall(Mat.shader("fn vertex(in: VertexIn) -> Vertex { var v = new_vertex(in); v.position.y += trace(in.position, in.normal).distance; return v; }", { reach: 1 }))))).toContain("where a vertex is moved");
        expect(await said(flat(wall(Mat.lit({}))).environment(Env.shader("fn sky(dir: vec3f) -> vec3f { return trace(vec3f(0.0), dir).color; }")))).toContain("a sky");
    });
});
