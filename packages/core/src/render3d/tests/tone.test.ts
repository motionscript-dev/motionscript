import { describe, expect, it } from "vitest";
import { Graphics3D } from "../graphics3d";
import { looksOf3D } from "../looks";
import { Scene3D } from "../scene3d";
import { lerpTone3D, Tone, toneIssue3D, toneOf, type ToneData3D } from "../tone";
import { forEachTexture3D } from "../walk";

const INKS = "struct Params { ink: f32 }\nfn tone(in: ToneIn) -> vec3f { return new_tone(in) * u.ink; }";
const inks = (ink: number) => Tone.shader(INKS, { uniforms: { ink } });

describe("a tone curve written in WGSL", () => {
    it("is a value with its source, a document's the same", () => {
        expect(inks(1)).toEqual({ type: "shader", source: INKS, language: "wgsl", contract: 1, uniforms: { ink: 1 } });
        const stored = { type: "shader", source: INKS, uniforms: [{ name: "ink", value: 1 }], textures: [{ name: "lut", src: "lut.png" }] };
        expect(toneIssue3D(stored)).toBeUndefined();
        expect(toneOf(stored)).toEqual({ ...inks(1), textures: { lut: "lut.png" } });
        // Every frame asks.
        expect(toneOf(stored)).toBe(toneOf(stored));
    });

    it("says what is wrong with it", () => {
        expect(toneIssue3D({ type: "shader" })).toMatch(/needs its WGSL `source`/);
        expect(toneOf({ type: "shader" })).toBeUndefined();
        expect(toneIssue3D({ ...inks(1), exposure: 1 })).toMatch(/no `exposure`/);
        expect(toneIssue3D({ type: "agx", source: INKS })).toMatch(/no `source`/);
    });

    it("moves its numbers in a tween, and changes to another at the end", () => {
        expect(lerpTone3D<ToneData3D>(inks(1), inks(3), 0.5)).toEqual(inks(2));
        expect(lerpTone3D<ToneData3D>(inks(1), Tone.agx(), 0.9)).toEqual(inks(1));
        expect(lerpTone3D<ToneData3D | null>(inks(1), null, 1)).toBeNull();
    });

    it("has its pictures loaded, and is a look by its source", () => {
        const scene = (ink: number) => new Scene3D().tone({ mapping: Tone.shader(INKS, { uniforms: { ink }, textures: { lut: "lut.png" } }) }).draw(new Graphics3D().box({}));
        const pictures: unknown[] = [];
        forEachTexture3D(scene(1), (t) => void pictures.push(t));
        expect(pictures).toEqual(["lut.png"]);
        expect(looksOf3D(scene(1))).toEqual(looksOf3D(scene(2)));
        expect(looksOf3D(scene(1))).toContainEqual(expect.objectContaining({ kind: "frame", tone: expect.objectContaining({ source: INKS }) }));
    });
});
