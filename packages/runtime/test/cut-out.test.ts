import { compareMasks, maskFromOutline } from "@motionscript/core";
import { describe, expect, it } from "vitest";
import { cutOut, type Outline3D, type StagePicture3D } from "../src";
import { minCut } from "../src/stage3d/min-cut";

const WIDTH = 800, HEIGHT = 600;
function random(seed: number) {
    let state = seed >>> 0;
    return () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state / 4294967296; };
}

/** A round thing with a bump and a hole, 200 px from its middle on average. */
const edge = (a: number) => 190 + 25 * Math.sin(3 * a) + 12 * Math.cos(7 * a);
const thing = (x: number, y: number) => { const dx = x + 0.5 - 400, dy = y + 0.5 - 300; return Math.hypot(dx, dy) < edge(Math.atan2(dy, dx)) && Math.hypot(dx + 40, dy) > 60; };
const TRUTH = { width: WIDTH, height: HEIGHT, data: Uint8Array.from({ length: WIDTH * HEIGHT }, (_, i) => Number(thing(i % WIDTH, Math.floor(i / WIDTH)))) };

/** Grainy, before a background that is light on one side and dark on the other. */
function photo(colour: [number, number, number] = [150, 120, 90]): StagePicture3D {
    const next = random(5), data = new Uint8Array(WIDTH * HEIGHT * 4);
    for (let i = 0; i < WIDTH * HEIGHT; i++) {
        const light = 60 + (140 * (i % WIDTH)) / WIDTH, grain = (next() - 0.5) * 40, on = TRUTH.data[i];
        for (let c = 0; c < 3; c++) data[i * 4 + c] = Math.max(0, Math.min(255, (on ? colour[c] : light + (c === 1 ? 25 : 0)) + grain));
        data[i * 4 + 3] = 255;
    }
    return { width: WIDTH, height: HEIGHT, data };
}

/** Traced by eye: `count` points, each up to `off` px beside the edge. */
function traced(count: number, off: number, seed = 3): Outline3D {
    const next = random(seed), beside = () => (next() - 0.5) * 2 * off;
    const ring = (n: number, x: number, r: (a: number) => number) => Array.from({ length: n }, (_, i): [number, number] => { const a = (i * 2 * Math.PI) / n - Math.PI; return [x + Math.cos(a) * r(a) + beside(), 300 + Math.sin(a) * r(a) + beside()]; });
    return [ring(count, 400, edge), ring(10, 360, () => 60)];
}
const overlap = (outline: Outline3D) => compareMasks(TRUTH, maskFromOutline(WIDTH, HEIGHT, outline)).overlap;

describe("cutOut", { timeout: 60_000 }, () => {
    it("moves a rough outline and that of a hole to the edges", () => {
        const rough = traced(24, 5), { outline, moved, stopped } = cutOut(photo(), rough, { reach: 14 });
        expect(overlap(rough)).toBeLessThan(0.96);
        expect(overlap(outline)).toBeGreaterThan(0.985);
        expect(outline).toHaveLength(2);
        expect(moved.most).toBeGreaterThan(4);
        expect(stopped).toEqual([]);
    });

    it("keeps the rough line where the picture says nothing, and says that it does", () => {
        // Its colour is that of the background on the right.
        const rough = traced(24, 4), { outline, unsure } = cutOut(photo([178, 200, 178]), rough, { reach: 14 });
        expect(overlap(outline)).toBeGreaterThan(overlap(rough) - 0.01);
        expect(unsure.some(({ x, width }) => x + width > 540)).toBe(true);
    });

    it("says where the edge is out of its reach", () => {
        const [ring, hole] = traced(24, 2), pushed = (by: number) => cutOut(photo(), [ring.map(([x, y]): [number, number] => (x > 540 ? [x - by, y] : [x, y])), hole], { reach: 14 });
        expect(pushed(12).stopped.every(({ x }) => x > 480)).toBe(true);
        expect(pushed(12).stopped.length).toBeGreaterThan(0);
        // Further in, both sides of the line are the subject, and nothing tells it which way to go.
        for (const by of [20, 50]) expect(pushed(by).unsure[0]).toMatchObject({ x: expect.closeTo(515, -2) as number, height: expect.closeTo(225, -2) as number });
    });

    it("leaves the line alone where something else stands in front", () => {
        const rough = traced(24, 5), hidden = [{ x: 0, y: 0, width: 330, height: HEIGHT }];
        const left = (outline: Outline3D) => maskFromOutline(WIDTH, HEIGHT, outline).data.filter((_, i) => i % WIDTH < 300);
        const same = (a: Uint8Array, b: Uint8Array) => a.reduce((sum, v, i) => sum + Number(v !== b[i]), 0);
        expect(same(left(cutOut(photo(), rough, { reach: 14, hidden }).outline), left(rough))).toBeLessThan(250);
        expect(same(left(cutOut(photo(), rough, { reach: 14 }).outline), left(rough))).toBeGreaterThan(800);
        expect(() => cutOut(photo(), [[[10, 10], [10.1, 10], [10, 10.1]]])).toThrow("nothing inside");
    });
});

describe("minCut", () => {
    it("finds the cheapest of all ways to part a graph", () => {
        for (let seed = 1; seed <= 60; seed++) {
            const next = random(seed), n = 9, pull = Float64Array.from({ length: n }, () => (next() - 0.5) * 6), pairs: [number, number, number][] = [];
            for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) if (next() < 0.45) pairs.push([i, j, next() * 2]);
            const edges = { count: pairs.length, from: Int32Array.from(pairs, (p) => p[0]), to: Int32Array.from(pairs, (p) => p[1]), cost: Float32Array.from(pairs, (p) => p[2]) };
            const price = (side: (i: number) => number) => pull.reduce((sum, v, i) => sum + (v > 0 && !side(i) ? v : v < 0 && side(i) ? -v : 0), 0) + pairs.reduce((sum, [i, j], k) => sum + (side(i) === side(j) ? 0 : edges.cost[k]), 0);
            const found = minCut(pull, edges), least = Math.min(...Array.from({ length: 2 ** n }, (_, ways) => price((i) => (ways >> i) & 1)));
            expect(price((i) => found[i])).toBeCloseTo(least, 4);
        }
    });
});
