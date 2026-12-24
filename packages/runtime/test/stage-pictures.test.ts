import { describe, expect, it } from "vitest";
import { composeSheet, givenCamera3D, matchStageCamera3D, resizePicture, Stage3DError } from "../src";
import { eachDot } from "../src/stage3d/bitmap-font";

/** The parts of a review and a comparison that take no renderer; `@motionscript/server` and `cli` draw whole ones. */

const picture = (width: number, height: number, pixel: (x: number, y: number) => number[]) =>
    ({ width, height, data: Uint8Array.from(Array.from({ length: width * height }, (_, i) => pixel(i % width, Math.floor(i / width))).flat()) });

describe("resizePicture", () => {
    it("averages what each pixel covers, whole or in part", () => {
        const from = picture(3, 1, (x) => [[0, 0, 0, 255], [90, 90, 90, 255], [255, 255, 255, 255]][x]);
        expect([...resizePicture(from, 1, 1).data]).toEqual([115, 115, 115, 255]);
        // One and a half pixels each.
        expect([...resizePicture(from, 2, 1).data]).toEqual([30, 30, 30, 255, 200, 200, 200, 255]);
        expect([...resizePicture(from, 6, 1).data].filter((_, i) => i % 4 === 0)).toEqual([0, 0, 90, 90, 255, 255]);
    });

    it("takes no colour from what is see-through", () => {
        const from = picture(2, 1, (x) => (x ? [0, 255, 0, 0] : [200, 0, 0, 255]));
        expect([...resizePicture(from, 1, 1).data]).toEqual([200, 0, 0, 128]);
    });
});

describe("composeSheet", () => {
    it("lays frames out in rows, and says where each is", () => {
        const frame = { image: picture(10, 6, () => [255, 0, 0, 255]), label: "A" };
        const { sheet, cells } = composeSheet([frame, frame, frame], 2);
        expect(cells.map(({ x, y }) => [x, y])).toEqual([[8, 8], [26, 8], [8, 44]]);
        const at = (cells[1].y * sheet.width + cells[1].x) * 4;
        expect([...sheet.data.slice(at, at + 4)]).toEqual([255, 0, 0, 255]);
    });
});

describe("the label face", () => {
    it("has every glyph a label uses, five dots wide and seven high", () => {
        const drawn = (char: string) => {
            const dots: string[] = [];
            eachDot(char, (x, y) => { expect(x).toBeLessThan(5); expect(y).toBeLessThan(7); dots.push(`${x},${y}`); });
            return dots.join();
        };
        const glyphs = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.,:-+_/()%?"].map(drawn);
        expect(new Set(glyphs).size).toBe(glyphs.length);
        expect(drawn("~")).toBe(drawn("?"));
        expect(drawn(" ")).toBe("");
    });
});

describe("a camera from outside", () => {
    it("is a match, an engine camera or a stage's props", () => {
        const camera = { type: "perspective", position: { x: 0, y: 1, z: 5 }, fov: 40 };
        expect(givenCamera3D({ size: { width: 4, height: 3 }, camera })).toEqual({ size: { width: 4, height: 3 }, camera });
        expect(givenCamera3D({ orbit: 60, target: [0, 1, 0] })).toMatchObject({ size: null, camera: { type: "perspective", orbit: 30, distance: 8 } });
        expect(() => givenCamera3D({ zoom: 3 })).toThrow(Stage3DError);
    });

    it("refuses points that are not pairs, with one written out", () => {
        const refused = () => matchStageCamera3D([{ pixel: [1] }], { width: 10, height: 10 });
        expect(refused).toThrow(/points\[0\] needs/);
        expect(() => matchStageCamera3D(undefined, { width: 10, height: 10 })).toThrow(expect.objectContaining({ code: "INVALID_POINT", fix: expect.stringContaining('"at"') }));
    });
});
