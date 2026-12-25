import { describe, expect, it } from "vitest";
import { composeSheet, describePhotos3D, givenCamera3D, resizePicture, solveStagePhotos3D, Stage3DError } from "../src";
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
        expect(givenCamera3D({ size: { width: 4, height: 3 }, camera: { ...camera, lookAt: [0, 0, 0] } })).toEqual({ size: { width: 4, height: 3 }, camera: { ...camera, lookAt: [0, 0, 0] } });
        expect(givenCamera3D({ orbit: 60, target: [0, 1, 0] })).toMatchObject({ size: null, camera: { type: "perspective", orbit: 30, distance: 8 } });
        expect(() => givenCamera3D({ zoom: 3 })).toThrow(Stage3DError);
    });

    it("refuses one that would be drawn otherwise than meant", () => {
        expect(() => givenCamera3D({ orbit: "90", distance: 3 })).toThrow('`orbit` is "90", which is no number.');
        expect(givenCamera3D({ position: { x: 0, y: 1, z: 5 } }).notes).toEqual([expect.stringContaining("nothing to look at")]);
    });
});

describe("photos from outside", () => {
    /** Straight on from 6 before the middle of a 2 by 2 by 1 block, 200 px a unit at depth 6. */
    const spot = (name: string, x: number, y: number, z: number) => ({ name, at: [x, y, z], pixel: [400 + (x * 1200) / (6 - z), 300 - ((y - 1) * 1200) / (6 - z)] });
    const points = [spot("a", -1, 0, 0.5), spot("b", 1, 0, 0.5), spot("c", 1, 2, 0.5), spot("d", -1, 2, 0.5), spot("e", 1, 2, -0.5), spot("f", -1, 2, -0.5), spot("g", 0, 0.5, 0)];

    it("solve one photo, and are read back by its name or alone", async () => {
        const answer = await solveStagePhotos3D({ size: [800, 600], within: 0, points, outline: [[[1, 2], [3, 4], [5, 6]]] });
        expect(answer.cameras[0].stage.orbit).toBeCloseTo(90, 0);
        expect(answer.photos).toMatchObject([{ name: "photo", width: 800, height: 600, outline: [[[1, 2], [3, 4], [5, 6]]] }]);
        const text = describePhotos3D(answer).join("\n");
        expect(text).toMatch(/orbit (90|89\.9|90\.1).* elevation/);
        expect(text).toContain("if each mark is on the spot its name says");
        const saved = JSON.parse(JSON.stringify(answer)) as Record<string, unknown>;
        expect(givenCamera3D(saved)).toMatchObject({ size: { width: 800, height: 600 }, camera: { type: "perspective" }, within: { direction: expect.any(Number) as number } });
        expect(() => givenCamera3D(saved, "side")).toThrow('There is no camera of a photo "side".');
    });

    it("ask the host for a size that is not written, and refuse what they cannot read", async () => {
        const asked: unknown[] = [];
        const several = { photos: [{ name: "one", file: "one.jpg" }, { name: "two", size: { width: 800, height: 600 } }], within: 0, points: points.map(({ pixel, ...point }) => ({ ...point, pixels: { one: pixel, two: pixel } })) };
        const answer = await solveStagePhotos3D(several, { sizeOf: (entry) => { asked.push(entry.file); return { width: 800, height: 600 }; } });
        expect(asked).toEqual(["one.jpg"]);
        expect(answer.cameras.map((camera) => camera.photo)).toEqual(["one", "two"]);
        const refused = (json: Record<string, unknown>) => solveStagePhotos3D(json).then(() => null, (error: Stage3DError) => ({ code: error.code, message: error.message, fix: error.fix }));
        expect(await refused({ points })).toMatchObject({ code: "NO_SIZE" });
        expect(await refused({ size: [10, 10] })).toMatchObject({ code: "INVALID_POINT", fix: expect.stringContaining('"at"') as string });
        expect(await refused({ size: [10, 10], points: [{ name: "ear", pixel: [1] }] })).toMatchObject({ code: "INVALID_POINT", message: expect.stringContaining('"ear" needs `pixel` as two numbers') as string });
        expect(await refused({ size: [800, 600], points: [...points, { name: "ear", pixel: [2000, 2] }] })).toMatchObject({ code: "INVALID_POINT", message: expect.stringContaining("which is 800 x 600") as string });
    });
});
