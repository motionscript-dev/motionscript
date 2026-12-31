import { describe, expect, it } from "vitest";
import { Graphics3D, Mat, Post } from "@motionscript/core";
import { adapter, lab, SIZE, type Rgb } from "./lab.js";

/** What a pass over the picture may ask about each pixel. */

describe.skipIf(!adapter)("a post pass asks about a pixel", () => {
    /** Two boards, the left one turned a little to the left, a box in front of the right one's half, nothing past them. */
    const scene = (one: ReturnType<typeof lab>, source: string) => {
        const g = new Graphics3D()
            .plane({ width: 0.8, height: 1.6, position: [-0.45, 0, 0], rotation: [0, -30, 0], material: Mat.lit({ fill: "#ff0000", roughness: 1 }) })
            .plane({ width: 0.8, height: 1.6, position: [0.45, 0, 0], material: Mat.lit({ fill: "#ff0000", roughness: 1, layers: [{ mask: { type: "noise", scale: 4 }, material: { fill: "#00ff00" } }] }) })
            .box({ width: 0.2, height: 0.2, depth: 0.2, position: [0.45, 0.6, 0.6], material: Mat.lit({ fill: "#ff0000", roughness: 1 }) });
        return one.front(g).light({ type: "sun", orbit: 90, elevation: 45, shadow: true }).shadows().post([Post.shader(`fn post(in: PostIn) -> vec4f { ${source} }`)]);
    };
    const drawn = async (source: string) => {
        const one = lab(), px = await one.draw(scene(one, source)), issues = one.issues(), passes = one.passes();
        one.free();
        expect(issues).toEqual([]);
        return { passes, at: (x: number, y: number): Rgb => { const i = (Math.floor((0.5 - y / 2) * SIZE) * SIZE + Math.floor((0.5 + x / 2) * SIZE)) * 4; return [px[i]!, px[i + 1]!, px[i + 2]!]; } };
    };

    it("which way it faces", { timeout: 60_000 }, async () => {
        const { at, passes } = await drawn("return vec4f(in.normal * 0.5 + 0.5, 1.0);");
        const [left, right, none] = [at(-0.45, 0), at(0.45, 0), at(0.95, 0.95)];
        const seen = (n: Rgb): Rgb => n.map((v) => Math.round(255 * (1.055 * (v * 0.5 + 0.5) ** (1 / 2.4) - 0.055))) as Rgb;
        seen([-0.5, 0, Math.sqrt(3) / 2]).forEach((v, i) => expect(Math.abs(left[i]! - v)).toBeLessThan(3));
        seen([0, 0, 1]).forEach((v, i) => expect(Math.abs(right[i]! - v)).toBeLessThan(3));
        seen([0, 0, 0]).forEach((v, i) => expect(Math.abs(none[i]! - v)).toBeLessThan(3));
        expect(passes).toContain("r3d-asked");
    });

    it("whose it is, and which material shows", { timeout: 60_000 }, async () => {
        const colour = (n: string) => `let i = ${n}; return vec4f(f32(i & 1u), f32((i >> 1u) & 1u), f32((i >> 2u) & 1u), 1.0);`;
        const number = ([r, g, b]: Rgb) => +(r > 128) + 2 * +(g > 128) + 4 * +(b > 128);
        const object = await drawn(colour("in.object"));
        const of = [object.at(-0.45, 0), object.at(0.45, 0), object.at(0.45, 0.6), object.at(0.95, 0.95)].map(number);
        expect(new Set(of.slice(0, 3)).size).toBe(3);
        expect([of.slice(0, 3).includes(0), of[3]]).toEqual([false, 0]);
        const material = await drawn(colour("scene_material(in.uv)"));
        // The board to the left and the box are of one material; the other's layer covers half of it.
        const [left, box] = [number(material.at(-0.45, 0)), number(material.at(0.45, 0.6))];
        expect(left).toBe(box);
        const right = new Set(Array.from({ length: 200 }, (_, i) => number(material.at(0.15 + (i % 20) * 0.03, -0.7 + Math.floor(i / 20) * 0.1))));
        expect(right.size).toBe(2);
        expect(right.has(left)).toBe(false);
    });

    it("the same of a line in pixels, dashes and all, as of one in metres", { timeout: 60_000 }, async () => {
        const asked = async (source: string, stroke: object) => {
            const one = lab(), g = new Graphics3D()
                .plane({ width: 1.6, height: 1.6, rotation: [0, -30, 0], position: [0, 0, -1], material: Mat.lit({ fill: "#ff0000", roughness: 1 }) })
                .line({ points: [[-0.75, 0, 0], [0.75, 0, 0]], stroke: { fill: "#00ff00", ...stroke } })
                .line({ points: [[-0.75, 0.5, 0], [0.75, 0.5, 0]], stroke: { fill: "#0000ff", ...stroke } });
            const px = await one.draw(one.front(g).post([Post.shader(`fn post(in: PostIn) -> vec4f { ${source} }`)])), issues = one.issues();
            one.free();
            expect(issues).toEqual([]);
            return (x: number, y: number) => px[(Math.floor((0.5 - y / 2) * SIZE) * SIZE + Math.floor((0.5 + x / 2) * SIZE)) * 4]!;
        };
        const number = (of: string) => `return vec4f(vec3f(f32(${of}) / 8.0), 1.0);`;
        for (const stroke of [{ weight: 6 }, { weight: 6 / 48, weightUnit: "m" }]) {
            const what = JSON.stringify(stroke);
            for (const of of ["in.object", "in.material"]) {
                const at = await asked(number(of), stroke), said = [at(0, -0.4), at(0, 0), at(0, 0.5)];
                expect(new Set(said).size, `${of} of ${what}`).toBe(3);
                expect(said, `${of} of ${what}`).not.toContain(0);
            }
            const facing = await asked("return vec4f(vec3f(in.normal.z), 1.0);", stroke);
            expect(facing(0, 0), what).toBeGreaterThan(250);
            expect(facing(0, -0.4), what).toBeLessThan(250);
            const dashed = await asked(number("in.object"), { ...stroke, dash: [0.5, 0.5] });
            expect([dashed(-0.5, 0) === dashed(0, 0), dashed(0, 0)], what).toEqual([false, dashed(0, -0.4)]);
        }
    });

    it("what is in the shade", { timeout: 60_000 }, async () => {
        const { at } = await drawn("return vec4f(vec3f(in.shadow), 1.0);");
        // Of the box, as far under it as it stands in front.
        expect(at(0.45, 0)[0]).toBeLessThan(20);
        expect([at(0.45, -0.6)[0], at(-0.45, 0)[0], at(0.95, 0.95)[0]]).toEqual([255, 255, 255]);
    });

    it("nothing, and pays for nothing", { timeout: 60_000 }, async () => {
        const { passes } = await drawn("let normal = in.uv.x; return vec4f(vec3f(normal), 1.0);");
        expect(passes).not.toContain("r3d-asked");
        expect(passes).not.toContain("r3d-motion");
    });
});
