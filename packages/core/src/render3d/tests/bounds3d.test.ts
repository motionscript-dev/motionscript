import { describe, expect, it } from "vitest";
import { geometryBounds3D, instancesBox3, type Box3 } from "../bounds3d";

/** Positions that count how often they are read. */
function counted(values: number[]) {
    let reads = 0;
    const position = new Proxy(values, { get: (of, key) => { if (key !== "length") reads++; return Reflect.get(of, key); } });
    return { position, reads: () => reads };
}

const UNIT: Box3 = { min: { x: -1, y: -1, z: -1 }, max: { x: 1, y: 1, z: 1 } };

describe("the box of a buffer", () => {
    it("is worked out once for arrays that never change", () => {
        const { position, reads } = counted([0, 0, 0, 1, 2, 3]);
        const box = geometryBounds3D({ type: "buffer", position, staticData: true });
        expect(box?.max).toEqual({ x: 1, y: 2, z: 3 });
        const once = reads();
        expect(geometryBounds3D({ type: "buffer", position, staticData: true })).toBe(box);
        expect(reads()).toBe(once);
    });

    it("follows one written to in place, by its revision", () => {
        const position = new Float32Array([0, 0, 0, 1, 1, 1]);
        expect(geometryBounds3D({ type: "buffer", position, revision: 1 })?.max.x).toBe(1);
        position[3] = 5;
        expect(geometryBounds3D({ type: "buffer", position, revision: 1 })?.max.x).toBe(1);
        expect(geometryBounds3D({ type: "buffer", position, revision: 2 })?.max.x).toBe(5);
    });

    it("is worked out afresh where nothing says the arrays are the same", () => {
        const position = new Float32Array([0, 0, 0, 1, 1, 1]);
        expect(geometryBounds3D({ type: "buffer", position })?.max.x).toBe(1);
        position[3] = 5;
        expect(geometryBounds3D({ type: "buffer", position })?.max.x).toBe(5);
    });
});

describe("the box around many of one geometry", () => {
    it("holds them all, and is worked out once for the same placements", () => {
        const { position: instances, reads } = counted([]) as unknown as { position: { position: [number, number, number] }[]; reads: () => number };
        instances.push({ position: [0, 0, 0] }, { position: [10, 0, 0] });
        const box = instancesBox3(UNIT, instances);
        expect(box).toEqual({ min: { x: -1, y: -1, z: -1 }, max: { x: 11, y: 1, z: 1 } });
        const once = reads();
        expect(instancesBox3({ min: { ...UNIT.min }, max: { ...UNIT.max } }, instances)).toBe(box);
        expect(reads()).toBe(once);
        expect(instancesBox3({ min: UNIT.min, max: { x: 2, y: 1, z: 1 } }, instances)?.max.x).toBe(12);
    });

    it("is none where there are none", () => {
        expect(instancesBox3(UNIT, [])).toBeNull();
    });
});
