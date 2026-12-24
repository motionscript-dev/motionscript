import { describe, expect, it } from "vitest";
import { compareMasks, maskFromOutline, maskFromPixels, outlineOf, type SubjectMask } from "@/review3d/outline";

const W = 200, H = 150;

function mask(inside: (x: number, y: number) => boolean): SubjectMask {
    const data = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) data[y * W + x] = Number(inside(x, y));
    return { width: W, height: H, data };
}

const box = (left: number, top: number, w: number, h: number) => (x: number, y: number) => x >= left && x < left + w && y >= top && y < top + h;

describe("compareMasks", () => {
    it("scores a shape against itself as 1, with nothing to change", () => {
        const { overlap, differences, advice } = compareMasks(mask(box(50, 40, 80, 60)), mask(box(50, 40, 80, 60)));
        expect(overlap).toBe(1);
        expect(differences).toEqual([]);
        expect(advice).toEqual(["The outlines agree to within 1% of the subject's size."]);
    });

    it("scores a box moved half its width as a third, and says which way", () => {
        const { overlap, missing, extra, advice } = compareMasks(mask(box(40, 40, 60, 60)), mask(box(70, 40, 60, 60)));
        expect(overlap).toBeCloseTo(1 / 3, 6);
        expect(missing).toBeCloseTo(0.5, 6);
        expect(extra).toBeCloseTo(0.5, 6);
        expect(advice[0]).toBe("Its middle sits 30 px too far right.");
    });

    it("scores a disc inside a larger one by their areas, and says it is too small", () => {
        const disc = (r: number) => mask((x, y) => Math.hypot(x - 100, y - 75) < r);
        const { overlap, advice } = compareMasks(disc(50), disc(40));
        expect(overlap).toBeCloseTo(0.64, 2);
        expect(advice[0]).toMatch(/whole model is 20% too small/);
    });

    it("finds a missing spire and an extra step where they are, farthest first", () => {
        const body = box(60, 60, 80, 60), spire = box(95, 20, 10, 40), step = box(140, 105, 20, 15);
        const { differences } = compareMasks(mask((x, y) => body(x, y) || spire(x, y)), mask((x, y) => body(x, y) || step(x, y)));
        expect(differences.map((d) => [d.kind, d.where])).toEqual([["missing", "top"], ["extra", "bottom right"]]);
        expect(differences[0].y).toBe(20);
        expect(differences[0].distance).toBeCloseTo(40, 0);
        expect(differences[1].x).toBe(159);
        expect(differences[1].distance).toBeCloseTo(20, 0);
    });

    it("names a long uneven edge a few times, not once for every bump", () => {
        const { differences } = compareMasks(mask(box(40, 60, 120, 60)), mask((x, y) => x >= 40 && x < 160 && y < 120 && y >= 54 - (x % 4 < 2 ? 3 : 0)));
        for (const a of differences) for (const b of differences) if (a !== b) expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(10);
    });

    it("speaks in the pixels of the picture the masks were made smaller than", () => {
        const { differences, reference, advice } = compareMasks(mask(box(40, 40, 60, 60)), mask(box(70, 40, 60, 60)), { scale: 10 });
        expect(reference).toEqual({ x: 400, y: 400, width: 600, height: 600 });
        expect(advice[0]).toContain("300 px too far right");
        expect(differences[0].distance).toBeCloseTo(300, 0);
        expect(differences[0].fraction).toBeCloseTo(0.5, 2);
    });

    it("answers an empty mask in words", () => {
        const empty = mask(() => false), full = mask(box(1, 1, 5, 5));
        expect(compareMasks(empty, full)).toMatchObject({ overlap: 0, differences: [] });
        expect(compareMasks(full, empty).advice[0]).toMatch(/does not show/);
    });
});

describe("outlineOf and maskFromPixels", () => {
    const paint = (colour: (x: number, y: number) => number[]) => Uint8Array.from(Array.from({ length: 36 }, (_, i) => colour(i % 6, Math.floor(i / 6))).flat());

    it("tells the outer edge from the border between two parts and from a crease", () => {
        const inside = (x: number, y: number) => x >= 1 && x <= 4 && y >= 1 && y <= 4;
        const parts = paint((x, y) => (inside(x, y) ? [x < 3 ? 32 : 96, 0, 255, 255] : [0, 0, 0, 255]));
        const flat = paint(() => [128, 128, 255, 255]);
        const { outline, mask: drawn } = outlineOf({ width: 6, height: 6, parts, normals: flat });
        expect(drawn.data.reduce((a, b) => a + b)).toBe(16);
        expect([...outline.slice(12, 18)]).toEqual([0, 2, 1, 0, 2, 0]);
        const one = paint((x, y) => (inside(x, y) ? [32, 0, 255, 255] : [0, 0, 0, 0]));
        const bent = paint((_, y) => (y < 3 ? [128, 255, 128, 255] : [128, 128, 255, 255]));
        expect(outlineOf({ width: 6, height: 6, parts: one, normals: flat }).outline[14]).toBe(0);
        expect(outlineOf({ width: 6, height: 6, parts: one, normals: bent }).outline[14]).toBe(1);
    });

    it("reads a cut-out by its alpha and an opaque picture by its brightness", () => {
        const left = (x: number) => x < 3;
        const cut = maskFromPixels(6, 6, paint((x) => (left(x) ? [0, 0, 0, 255] : [0, 0, 0, 0])));
        const painted = maskFromPixels(6, 6, paint((x) => (left(x) ? [255, 255, 255, 255] : [0, 0, 0, 255])));
        expect(cut.data).toEqual(painted.data);
        expect([...cut.data.slice(0, 6)]).toEqual([1, 1, 1, 0, 0, 0]);
    });

    it("fills a traced outline, and leaves out a hole traced inside it", () => {
        const { data } = maskFromOutline(8, 6, [[[1, 1], [7, 1], [7, 5], [1, 5]], [[3, 2], [5, 2], [5, 4], [3, 4]]]);
        const rows = Array.from({ length: 6 }, (_, y) => [...data.slice(y * 8, y * 8 + 8)].join(""));
        expect(rows).toEqual(["00000000", "01111110", "01100110", "01100110", "01111110", "00000000"]);
    });
});
