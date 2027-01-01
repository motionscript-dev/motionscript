import { describe, expect, it } from "vitest";
import { Brushes } from "@/attributes/shape/stroke/brush";
import { Effects } from "@/attributes/shape/effects/chain";
import { Fills } from "@/attributes/shape/fill/chain";
import { Buf, Gpu } from "@/render3d/gpu";
import { Env, Fog, Mat, Post, Tex } from "@/render3d/builders";
import { Light } from "@/render3d/light";
import { Lighting } from "@/render3d/lighting";
import { Mask } from "@/render3d/masks";
import { Tone } from "@/render3d/tone";
import type { ShaderCode } from "../source";

const MAKERS: Record<string, (code: ShaderCode) => unknown> = {
    "Mat.shader": (code) => Mat.shader(code),
    "Mat.volume": (code) => Mat.volume(code),
    "Env.shader": (code) => Env.shader(code),
    "Fog.volume": (code) => Fog.volume(code),
    "Post.shader": (code) => Post.shader(code),
    "Lighting.shader": (code) => Lighting.shader(code),
    "Light.shader": (code) => Light.shader(code),
    "Mask.shader": (code) => Mask.shader(code),
    "Tone.shader": (code) => Tone.shader(code),
    "Tex.shader": (code) => Tex.shader(code, { width: 4, height: 4 }).program.passes[0],
    "Buf.compute": (code) => Buf.compute(code, { count: 1 }).program.passes[0],
    "Gpu.kernel": (code) => Gpu.kernel(code, { over: "a" }),
    "Gpu.draw": (code) => Gpu.draw(code, { count: 3, targets: ["a"] }),
    "Fills.shader": (code) => Fills.shader(code).list[0],
    "Brushes.shader": (code) => Brushes.shader(code),
    "Effects.shader": (code) => Effects.shader(typeof code === "string" ? { source: code } : code).list[0],
};
// What a loaded component holds where it named a file.
const loaded = { source: "fn a() {}" } as unknown as ShaderCode;

describe.each(Object.entries(MAKERS))("%s", (name, make) => {
    it("takes what was read from a file as it takes the text", () => {
        expect(make(loaded)).toEqual(make("fn a() {}"));
        expect(make(loaded)).toMatchObject({ source: "fn a() {}" });
    });
    it("says so where nothing read the file, or it is given twice", () => {
        expect(() => make({ file: "look/ink.wgsl" })).toThrow(`${name} names the file "look/ink.wgsl", which was not read`);
        expect(() => make({ file: "look/ink.wgsl", source: "fn a() {}" } as ShaderCode)).toThrow(`${name} is given both a \`file\` and its WGSL`);
    });
});

it("takes a program's types from a file", () => {
    const program = Gpu.program({ types: loaded, buffers: { a: Gpu.buffer({ type: "f32", count: 1 }) }, passes: [Gpu.kernel("x", { over: "a" })] });
    expect(program.types).toBe("fn a() {}");
});
