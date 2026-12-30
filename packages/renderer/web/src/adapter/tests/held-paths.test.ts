import { describe, expect, it } from "vitest";
import { toPathString, type PathCommand } from "@motionscript/core";
import { shapeOf } from "../shapes";

const commands = (): PathCommand[] => [
    { type: "M", x: -40, y: 10 },
    { type: "L", x: 20, y: 30 },
    { type: "C", x1: 30, y1: 30, x2: 40, y2: 0, x: 10, y: -25 },
    { type: "Z" },
];
const path = (data: unknown, state: Record<string, unknown> = {}) => shapeOf({ kind: "path", state: { data, ...state } as never });

describe("a path whose commands are frozen", () => {
    const frozen = Object.freeze(commands());

    it("has something to draw", () => {
        expect(path(frozen)!.fill!.points.length).toBeGreaterThan(8);
    });

    it.each([
        {},
        { x: 12, y: 7 },
        { rotation: 30, scale: { x: 2, y: 0.5 } },
        { centerBounds: [-50, -20, 60, 45] },
        { start: 0.2, end: 0.7 },
        { start: 0.2, end: 0.7, centerBounds: [-50, -20, 60, 45], y: 4 },
    ])("draws as one that isn't: %j", (state) => {
        const plain = path(commands(), state);
        expect(plain!.fill).toBeTruthy();
        for (let again = 0; again < 2; again++) expect(path(frozen, state)).toEqual(plain);
    });

    it("is the same path from one frame to the next", () => {
        expect(path(frozen, { y: 3 })!.fill).toBe(path(frozen, { y: 3 })!.fill);
    });

    it("is read again where it may have changed", () => {
        const data = commands();
        const before = path(data)!.fill;
        data[1] = { type: "L", x: 25, y: 60 };
        expect(path(data)!.fill).not.toEqual(before);
    });
});

describe("a path as a list of commands", () => {
    // Every command there is, whole and relative, one after another.
    const every: PathCommand[] = [
        { type: "M", x: -40, y: 10 }, { type: "l", x: 3.25, y: -1e-7 }, { type: "H", x: 12 }, { type: "v", y: 9 },
        { type: "S", x2: 4, y2: 5, x: 6, y: 7 }, { type: "c", x1: 1, y1: 2, x2: 3, y2: 4, x: 5, y: 6 }, { type: "s", x2: 4, y2: 5, x: 6, y: 7 },
        { type: "t", x: 2, y: 3 }, { type: "Q", x1: 1, y1: 2, x: 30, y: 40 }, { type: "T", x: 50, y: 6 }, { type: "q", x1: 1, y1: -2, x: 3, y: 4 },
        { type: "A", rx: 12, ry: 8, rotation: 20, largeArc: 1, sweep: 0, x: 70, y: -5 }, { type: "a", rx: 9, ry: 9, rotation: 0, largeArc: 0, sweep: 1, x: 5, y: 8 },
        { type: "Z" }, { type: "m", x: 4, y: 4 }, { type: "h", x: 8 }, { type: "V", y: 0 }, { type: "L", x: 0, y: -0 }, { type: "z" }, { type: "l", x: 1e21, y: 2 },
    ];
    const up = (c: PathCommand): PathCommand => ({
        ...c, ...("y" in c && { y: -c.y }), ...("y1" in c && { y1: -c.y1 }), ...("y2" in c && { y2: -c.y2 }), ...("sweep" in c && { sweep: (1 - c.sweep) as 0 | 1 }),
    });
    const centerBounds = [-1, -1, 1, 1];

    it("draws as its string does, turned over", () => {
        for (let n = 1; n <= every.length; n++) {
            const some = every.slice(0, n);
            expect(path(some, { centerBounds })!.fill).toEqual(path(toPathString(some.map(up)), { centerBounds })!.fill);
        }
    });

    it("is the same path where another list says the same", () => {
        expect(path(commands())!.fill).toBe(path(commands())!.fill);
        const other = commands();
        other[1] = { type: "L", x: 20, y: 30.001 };
        expect(path(other)!.fill).not.toBe(path(commands())!.fill);
    });

    it("reads a number that is none as its string does", () => {
        const wrong: PathCommand[] = [{ type: "M", x: 0, y: 0 }, { type: "L", x: NaN, y: 5 }, { type: "L", x: 8, y: 5 }];
        expect(path(wrong, { centerBounds })!.fill).toEqual(path(toPathString(wrong.map(up)), { centerBounds })!.fill);
    });
});
