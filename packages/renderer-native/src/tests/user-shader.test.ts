import { Geo, Graphics3D, Mat, Post, Scene3D, Solid, type Material3D } from "@motionscript/core";
import { describe, expect, it } from "vitest";
import { adapter, lab, picture, SIZE } from "./lab.js";

const stripes = picture(8, (x) => (x % 2 ? [255, 255, 255] : [0, 0, 0]));

/** What a sphere of this surface looks like in its middle, and what is said of it. */
async function middle(body: string, functions = "") {
    const one = lab();
    try {
        const surface = Mat.shader(`${functions}\nfn surface(in: SurfaceIn) -> Surface {\n  var s = new_surface(in);\n  s.color = vec3f(0.0);\n${body}\n  return s;\n}`, { textures: { albedo: stripes } });
        const px = await one.draw(one.front(new Graphics3D().sphere({ radius: 0.9, material: surface })));
        const at = (SIZE / 2) * (SIZE + 1) * 4;
        return { rgb: [...px.subarray(at, at + 3)], issues: one.issues() };
    } finally {
        one.free();
    }
}

describe.skipIf(!adapter)("a surface shader", () => {
    // Inside a loop, naga lost what a call is given when a constant component is part of it.
    it("calls a noise on a sum that has no name", async () => {
        const { rgb, issues } = await middle(`  let e = vec2f(0.0015, 0.0);\n  var sum = 0.0;\n  for (var i = 0; i < 4; i++) { sum += grain(i, in.local + vec3f(e.x, 0.0, 0.0)); }\n  s.emission = vec3f(1.0, 0.0, 0.0) * step(-100.0, sum);`, "fn grain(i: i32, p: vec3f) -> f32 { return fbm3(p * f32(i + 20)); }");
        expect(issues).toEqual([]);
        expect(rgb).toEqual([255, 0, 0]);
    });

    it("samples in a loop, at a sum that has no name", async () => {
        const { rgb, issues } = await middle(
            `  let e = vec2f(0.01, 0.0);\n  var sum = 0.0;\n  for (var i = 0; i < 4; i++) { sum += at(i, in.uv + vec2f(e.x, 0.0)) + at(i, in.uv - vec2f(e.x, 0.0)); }\n  s.emission = vec3f(0.0, step(0.0, sum), 0.0);`,
            "fn at(i: i32, q: vec2f) -> f32 { return sample_albedo(vec2f((f32(i) + q.x) / 4.0, q.y)).r; }",
        );
        expect(issues).toEqual([]);
        expect(rgb).toEqual([0, 255, 0]);
    });

    it("that is wrong is left out with its line, its function and that an object is missing", async () => {
        const { issues } = await middle("  s.color = vec3f(fbm(in.local * 3.0));");
        expect(issues).toEqual([expect.objectContaining({ kind: "shader", lacks: "object", message: expect.stringMatching(/line 5:\d+.*`fbm`.*`fbm3`/s) })]);
    });

    it("is compiled with its pipelines before a frame draws with it", { timeout: 120_000 }, async () => {
        const one = lab();
        const ball = Solid.sphere({ radius: 0.4, segments: 24 }), floor = Solid.box({ width: 4, height: 0.1, depth: 4 });
        const stage = (material: Material3D, more: (s: Scene3D) => Scene3D = (s) => s) => more(new Scene3D().perspective({ position: [0, 2, 4], target: [0, 0, 0], fov: 40 })
            .light({ type: "sun", orbit: 30, elevation: 40, shadow: true }).shadows()
            .draw(new Graphics3D().mesh(floor, { material: Mat.lit({ fill: "#888888" }), position: [0, -0.5, 0] }).mesh(ball, { material }).scatter({ on: floor, density: 4, things: { geometry: Geo.grass({ height: 0.2 }), material: { ...material, visible: true } as never } })));
        const lit = "fn surface(in: SurfaceIn) -> Surface { var s = new_surface(in); s.color = vec3f(0.2, 0.5, 0.9); return s; }";
        const moved = `fn vertex(in: VertexIn) -> Vertex { var v = new_vertex(in); v.position.y += 0.1; return v; }\n${lit}`;
        const cases: Record<string, [Material3D, ((s: Scene3D) => Scene3D)?]> = {
            "lit by the scene": [Mat.shader(lit)],
            "of its own light": [Mat.shader("fn shade(in: SurfaceIn) -> vec4f { return vec4f(0.2, 0.5, 0.9, 1.0); }")],
            "that moves": [Mat.shader(moved, { reach: 0.1 })],
            "see-through": [Mat.shader(lit, { transparent: true, depthWrite: false })],
            "of two sides": [Mat.shader(lit, { transparent: true, faces: "both" })],
            "that reads what is behind it": [Mat.shader("fn shade(in: SurfaceIn) -> vec4f { return vec4f(scene_color(in.screen).rgb * 0.9, 1.0); }")],
            "with a picture": [Mat.shader("fn shade(in: SurfaceIn) -> vec4f { return sample_foam(in.uv); }", { textures: { foam: stripes } })],
            "without indirect light": [Mat.shader(lit), (s) => s.indirect(false)],
            "beside reflections": [Mat.shader(lit), (s) => s.post([Post.ssr()])],
        };
        for (const [name, [shader, more]] of Object.entries(cases)) {
            // Each its own, or one case would find what another left.
            const material = { ...shader, source: `// ${name}\n${(shader as { source: string }).source}` } as Material3D;
            // All that isn't the shader's.
            await one.draw(stage(Mat.lit({ fill: "#ff0000" }), more));
            const scene = stage(material, more);
            const before = one.stats().pipelines3d!;
            await one.ahead(scene);
            const made = one.stats().pipelines3d!;
            expect(made, name).toBeGreaterThan(before);
            await one.draw(scene);
            expect(one.stats().pipelines3d, name).toBe(made);
            expect(one.issues(), name).toEqual([]);
        }
        one.free();
    });
});
