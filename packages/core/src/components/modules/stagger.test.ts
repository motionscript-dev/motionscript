import { describe, expect, it } from "vitest";

import { staggerProgress, staggerRanks, staggerSchedule } from "./stagger";

describe("staggerRanks", () => {
    it("ranks a line in each order", () => {
        expect(staggerRanks(4, "first")).toEqual([0, 1, 2, 3]);
        expect(staggerRanks(4, "last")).toEqual([3, 2, 1, 0]);
        expect(staggerRanks(5, "middle")).toEqual([2, 1, 0, 1, 2]);
        expect(staggerRanks(4, "middle")).toEqual([1, 0, 0, 1]);
        expect(staggerRanks(5, "ends")).toEqual([0, 1, 2, 1, 0]);
        expect(staggerRanks(4, "ends")).toEqual([0, 1, 1, 0]);
    });

    it("shuffles every rank once, the same for the same seed", () => {
        const ranks = staggerRanks(8, "shuffled", 7);
        expect([...ranks].sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
        expect(staggerRanks(8, "shuffled", 7)).toEqual(ranks);
        expect(staggerRanks(8, "shuffled", 8)).not.toEqual(ranks);
    });
});

describe("staggerSchedule", () => {
    it("moves everything at once at spread 0 and one after another at 1", () => {
        expect(staggerSchedule([0, 1, 2], 0)).toEqual([{ start: 0, length: 1 }, { start: 0, length: 1 }, { start: 0, length: 1 }]);
        const chained = staggerSchedule([0, 1, 2], 1);
        expect(chained.map((w) => w.start)).toEqual([0, 1 / 3, 2 / 3]);
        expect(chained[2].start + chained[2].length).toBeCloseTo(1);
    });

    it("starts each rank a spread of a piece's length after the one before, the last ending with the command", () => {
        const [a, b, c] = staggerSchedule([0, 1, 2], 0.5);
        expect(a.length).toBeCloseTo(0.5);
        expect(b.start - a.start).toBeCloseTo(0.25);
        expect(c.start + c.length).toBeCloseTo(1);
    });

    it("clamps progress to the piece's window", () => {
        const w = { start: 0.25, length: 0.5 };
        expect([0, 0.25, 0.5, 0.75, 1].map((t) => staggerProgress(w, t))).toEqual([0, 0, 0.5, 1, 1]);
    });
});
