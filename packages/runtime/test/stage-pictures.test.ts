import { describe, expect, it } from "vitest";
import { checkCompareOptions3D, closeUp, closeUps, composeSheet, describePhotos3D, givenCamera3D, photoMarks3D, resizePicture, solveStagePhotos3D, Stage3DError } from "../src";
import { eachDot } from "../src/stage3d/bitmap-font";
import { fitCamera } from "../src/stage3d/camera-fit";
import { placeAt, seenIn, viewOf, type PhotoView } from "../src/stage3d/photo-view";
import { bestColumns } from "../src/stage3d/sheet";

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

describe("bestColumns", () => {
    it("shows each panel as large as it can be", () => {
        const most = { width: 1500, height: 1600 };
        expect(bestColumns(4, 0.7, most).columns).toBe(2);
        expect(bestColumns(4, 0.3, most).columns).toBe(4);
        expect(bestColumns(3, 4, most).columns).toBe(1);
        expect(bestColumns(4, 1, most, 9).columns).toBe(4);
    });
});

describe("a photo's view", () => {
    it("sees a place where it puts it, off centre in a larger picture too", () => {
        const camera = { type: "perspective" as const, orbit: 30, elevation: 20, distance: 4, target: [0, 1, 0] as [number, number, number], fov: 30 };
        for (const frame of [undefined, { x: 300, y: 50, width: 1000, height: 700 }]) {
            const view = viewOf({ camera, frame }, { width: 600, height: 400 });
            const seen = seenIn(view, { x: 0.3, y: 1.2, z: -0.1 })!;
            const back = placeAt(view, seen.x, seen.y, seen.depth);
            expect([back.x, back.y, back.z].map((v) => Number(v.toFixed(6)))).toEqual([0.3, 1.2, -0.1]);
        }
        expect(seenIn(viewOf({ camera }, { width: 600, height: 400 }), { x: 0, y: 1, z: 0 })).toMatchObject({ x: 300, y: 200 });
    });
});

describe("fitCamera", { timeout: 60_000 }, () => {
    const photo = { width: 320, height: 240 };
    /** Balls, as the discs they nearly are. */
    const draw = (balls: readonly number[][]) => (view: PhotoView) => {
        const data = new Uint8Array(photo.width * photo.height);
        for (const [x, y, z, r] of balls) {
            const seen = seenIn(view, { x, y, z });
            if (!seen) continue;
            const reach = r * view.perUnit(seen.depth);
            for (let v = 0; v < photo.height; v++) for (let u = 0; u < photo.width; u++) if (Math.hypot(u + 0.5 - seen.x, v + 0.5 - seen.y) < reach) data[v * photo.width + u] = 1;
        }
        return Promise.resolve({ ...photo, data });
    };
    const camera = (orbit: number, elevation: number, distance: number) => ({ size: photo, camera: { type: "perspective" as const, orbit, elevation, distance, target: [0, 0.5, 0] as [number, number, number], fov: 30 } });
    const model = [[0, 0.5, 0, 0.45], [0.7, 0.6, 0, 0.2], [1, 0.8, 0.1, 0.12], [0, 1.1, 0, 0.18], [-0.3, 0.1, 0.6, 0.15], [0.4, 0.1, 0.6, 0.15]];
    const truth = camera(20, 15, 5);

    it("brings a camera a few degrees off back to the outline", async () => {
        const wanted = await draw(model)(viewOf(truth, photo));
        const { camera: fitted, move } = (await fitCamera(camera(23, 13, 5.2), photo, wanted, [0, 0.5, 0], draw(model)))!;
        expect(move.after).toBeGreaterThan(0.96);
        expect(move.after).toBeGreaterThan(move.before + 0.05);
        const [a, b] = [viewOf(fitted, photo).forward, viewOf(truth, photo).forward];
        expect((Math.acos(a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) * 180) / Math.PI).toBeLessThan(1.8);
    });

    it("does not bend the view to hide a wrong part", async () => {
        const wanted = await draw(model)(viewOf(truth, photo));
        const short = model.filter((_, i) => i !== 2);
        const { move } = (await fitCamera(truth, photo, wanted, [0, 0.5, 0], draw(short)))!;
        expect(move.turned).toBeLessThan(1);
        expect(Math.abs(move.farther)).toBeLessThan(0.02);
        expect(move.after).toBeLessThan(0.98);
    });
});

describe("checkCompareOptions3D", () => {
    const reference = picture(64, 64, () => [200, 200, 200, 255]);
    const square = [[[20, 20], [40, 20], [40, 40], [20, 40]]] as [number, number][][];
    const code = (options: Parameters<typeof checkCompareOptions3D>[0]) => {
        try { checkCompareOptions3D(options); return null; } catch (error) { return (error as Stage3DError).code; }
    };

    it("refuses what cannot be right before a stage is opened", () => {
        expect(code({ photos: [{ reference, mask: { outline: square } }] })).toBeNull();
        expect(code({ photos: [] })).toBe("INVALID_OPTION");
        expect(code({ photos: [{ reference: picture(1, 1, () => [0, 0, 0, 255]) }] })).toBe("INVALID_PICTURE");
        expect(code({ photos: [{ reference, mask: { ...reference, outline: square } }] })).toBe("INVALID_MASK");
        expect(code({ photos: [{ reference, mask: picture(64, 64, (x) => { const v = x > 20 && x < 40 ? 0 : 255; return [v, v, v, 255]; }) }] })).toBe(null);
        expect(code({ photos: [{ reference, mask: picture(64, 64, (x, y) => { const v = x > 20 && x < 40 && y > 20 && y < 40 ? 0 : 255; return [v, v, v, 255]; }) }] })).toBe("INVALID_MASK");
        expect(code({ photos: [{ reference }], region: { x: 70, y: 0, width: 10, height: 10 } })).toBe("INVALID_OPTION");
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

describe("closeUp", () => {
    const dotted = picture(400, 300, (x, y) => (x === 210 && y === 120 ? [255, 0, 0, 255] : [40, 40, 40, 255]));

    it("enlarges a part under lines that carry the picture's own pixels", () => {
        const { picture: shown, region, step, zoom } = closeUp(dotted, { region: { x: 200, y: 100, width: 40, height: 40 }, size: 400 });
        expect({ region, step, zoom }).toEqual({ region: { x: 200, y: 100, width: 40, height: 40 }, step: 10, zoom: 10 });
        const left = shown.width - 400, top = shown.height - 400, at = (x: number, y: number) => [...shown.data.subarray((y * shown.width + x) * 4, (y * shown.width + x) * 4 + 3)];
        // The pixel 210, 120 begins at the lines called 210 and 120.
        expect(at(left + 105, top + 205)).toEqual([255, 0, 0]);
        expect(at(left + 95, top + 205)).toEqual([40, 40, 40]);
        expect(at(left + 100, top + 195)).not.toEqual([40, 40, 40]);
    });

    it("draws the marks that are in the part, and refuses a part outside", () => {
        const pink = (marks: { name: string; pixel: [number, number] }[]) => closeUp(dotted, { region: { x: 200, y: 100, width: 40, height: 40 }, size: 400, marks }).picture.data.reduce((sum, v, i, data) => sum + Number(i % 4 === 0 && v === 255 && data[i + 1] === 0 && data[i + 2] === 170), 0);
        expect(pink([{ name: "ear", pixel: [220, 120] }])).toBeGreaterThan(30);
        expect(pink([{ name: "ear", pixel: [20, 120] }])).toBe(0);
        expect(() => closeUp(dotted, { region: { x: 500, y: 0, width: 10, height: 10 } })).toThrow("outside the picture, which is 400 x 300");
        expect(closeUp(dotted, { region: { x: 380, y: 290, width: 90, height: 90 } }).region).toEqual({ x: 380, y: 290, width: 20, height: 10 });
    });

    it("puts several parts on one sheet, each under lines of its own and over its name", () => {
        const regions = [{ name: "door", x: 200, y: 100, width: 40, height: 60 }, { x: 0, y: 0, width: 80, height: 40 }, { name: "sill", x: 300, y: 200, width: 60, height: 60 }];
        const { sheet, parts } = closeUps(dotted, regions);
        expect(parts.map(({ name }) => name)).toEqual(["door", "2", "sill"]);
        expect([sheet.width <= 1500, sheet.height <= 1600]).toEqual([true, true]);
        parts.forEach(({ region, zoom, x, y, w, h }, i) => {
            expect(region).toMatchObject({ x: regions[i].x, width: regions[i].width });
            expect(zoom).toBeGreaterThan(4);
            expect([x + w <= sheet.width, y + h <= sheet.height]).toEqual([true, true]);
            expect(parts.slice(0, i).every((other) => other.x + other.w <= x || other.y + other.h <= y)).toBe(true);
        });
        expect(() => closeUps(dotted, Array.from({ length: 13 }, () => regions[0]))).toThrow("13 parts are too many");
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
        expect(await refused([{ points }] as never)).toMatchObject({ code: "INVALID_POINT", message: expect.stringContaining("is a list") as string });
    });

    it("name what is written and not read, and what it could have been", async () => {
        const { warnings } = await solveStagePhotos3D({ size: [800, 600], within: 0, turnTable: true, note: "by eye", points: [{ ...points[0], side: "left" }, ...points.slice(1)] });
        expect(warnings.filter((line) => line.includes("is not read"))).toEqual([expect.stringMatching(/^`turnTable` in the file is not read\. What is: .*`turntable`/), expect.stringMatching(/^`side` of a point is not read/)]);
    });

    it("give the marks of one photo back, from what was written and from the answer", async () => {
        const written = { size: [800, 600], within: 0, points }, answer = await solveStagePhotos3D(written);
        expect(photoMarks3D(written)[1]).toEqual({ name: "b", pixel: points[1].pixel });
        expect(photoMarks3D(JSON.parse(JSON.stringify(answer)) as Record<string, unknown>, "photo")).toEqual(photoMarks3D(written).map(({ name, pixel }) => ({ name, pixel: pixel.map((v) => expect.closeTo(v, 6) as number) })));
        expect(photoMarks3D({ photos: [{ name: "one" }], points: [{ name: "a", pixels: { one: [1, 2] } }, { name: "b", pixels: { two: [1, 2] } }] }, "one")).toEqual([{ name: "a", pixel: [1, 2] }]);
    });

    it("say of the camera of a flipped photo what to do first", () => {
        const camera = { photo: "a", camera: { type: "perspective" }, size: { width: 4, height: 3 }, within: { direction: 1, distance: 0.1 }, stage: { distance: 2 }, marks: 9, error: { mean: 1 } };
        expect(givenCamera3D({ cameras: [camera], flipped: ["a"] }).notes).toEqual([expect.stringContaining("Flip the picture and its mask")]);
        expect(givenCamera3D({ cameras: [camera], flipped: [] })).toMatchObject({ within: { direction: 1, distance: 0.05 }, marks: { count: 9, error: 1 } });
    });
});
