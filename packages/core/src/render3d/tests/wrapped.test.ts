import { describe, expect, it } from "vitest";
import { Mat } from "@/render3d/builders";
import { WRAP_TILE, wrapNumber, wrapNumberRead } from "@/render3d/wrapped";

describe("Mat.wrapped", () => {
    it("reads both pictures from the top, and the map as numbers and not as colours", () => {
        const { type, textures, uniforms } = Mat.wrapped({ color: "color.jpg", map: { src: "map.png" }, piece: 2, roughness: 0.4 });
        expect(type).toBe("surface");
        expect(textures).toMatchObject({ color: { src: "color.jpg", flipY: false }, map: { src: "map.png", flipY: false, colorSpace: "linear", magFilter: "nearest", minFilter: "nearest" } });
        expect(uniforms).toMatchObject({ piece: 2, roughness: 0.4, relief: 0, metalness: 0, brightness: 1 });
    });

    it("draws relief, roughness and light of its own under the photos, each read only where it is given", () => {
        const wrap = { color: "color.jpg", map: "map.png" }, plain = Mat.wrapped(wrap);
        expect(plain.source).not.toMatch(/spots|pattern|glow/);
        expect(Object.keys(plain.textures!)).toEqual(["color", "map"]);
        const skin = Mat.wrapped({ ...wrap, maps: { normal: "n.png", orm: "orm.png", size: 0.5 }, relief: { normal: 0.6, photo: 0.004 } });
        // Occlusion, roughness and metalness are one picture here, and read once.
        expect(Object.keys(skin.textures!)).toHaveLength(4);
        expect(Object.values(skin.textures!)).toEqual(expect.arrayContaining([expect.objectContaining({ src: "n.png", colorSpace: "linear", wrapS: "repeat", flipY: false }), expect.objectContaining({ src: "orm.png" })]));
        expect(skin.uniforms).toMatchObject({ relief: 0.004, tilt: 0.6, across: [2, 0, 0], roughness: 1, metalness: 1 });
        const lamp = Mat.wrapped({ ...wrap, maps: { normal: { noise: "fbm", scale: 9 } }, emission: "#ff0000", emissionStrength: 3 });
        expect(Object.keys(lamp.textures!)).toHaveLength(2);
        expect(lamp.uniforms).toMatchObject({ bump: [9, 4, 0, 0], glow: [1, 0, 0], glowStrength: 3 });
    });

    it("hands on one object for one picture given as data, which goes to the GPU once for each", () => {
        const picture = () => ({ width: 1, height: 1, data: new Uint8Array(4) }), wrap = { color: picture(), map: picture() };
        const [one, two] = [Mat.wrapped(wrap), Mat.wrapped({ ...wrap, piece: 1 })];
        expect(two.textures!.color).toBe(one.textures!.color);
        expect(two.textures!.map).toBe(one.textures!.map);
        expect(two.source).toBe(one.source);
    });

    it("keeps a number in three bytes to 1 in 30,000, whatever its size", () => {
        for (const value of [0, 1, -1, 0.5, 1 / 3, -0.0071, 1234.5, 4e-9, -8e6]) {
            const bytes = wrapNumber(value);
            expect(bytes.every((v) => Number.isInteger(v) && v >= 0 && v <= 255)).toBe(true);
            expect(Math.abs(wrapNumberRead(bytes) - value)).toBeLessThanOrEqual(Math.abs(value) / 30_000);
        }
    });

    it("has a rim round each tile for three smaller pictures", () => {
        expect(WRAP_TILE.inner + 2 * WRAP_TILE.rim).toBe(WRAP_TILE.size);
    });
});
