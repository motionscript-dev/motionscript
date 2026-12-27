import { describe, expect, it } from "vitest";
import type { PathCommand } from "@motionscript/core";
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
