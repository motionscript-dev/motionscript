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
