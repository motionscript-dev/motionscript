import { Graphics3D, Mat } from "@motionscript/core";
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
});
