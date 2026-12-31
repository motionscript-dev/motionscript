import { describe, expect, it } from "vitest";
import { geometryBounds3D, instancesBox3, type Box3 } from "../bounds3d";
import { Geo } from "../builders";

/** Positions that count how often they are read. */
function counted(values: number[]) {
    let reads = 0;
    const position = new Proxy(values, { get: (of, key) => { if (key !== "length") reads++; return Reflect.get(of, key); } });
    return { position, reads: () => reads };
}

const UNIT: Box3 = { min: { x: -1, y: -1, z: -1 }, max: { x: 1, y: 1, z: 1 } };

describe("the box of a buffer", () => {
    it("is worked out once for the same arrays", () => {
        const { position, reads } = counted([0, 0, 0, 1, 2, 3]);
        const box = geometryBounds3D({ type: "buffer", position });
        expect(box?.max).toEqual({ x: 1, y: 2, z: 3 });
        const once = reads();
        expect(geometryBounds3D({ type: "buffer", position })).toBe(box);
        expect(reads()).toBe(once);
    });

    it("follows one written to in place, by its revision", () => {
        const position = new Float32Array([0, 0, 0, 1, 1, 1]);
        expect(geometryBounds3D({ type: "buffer", position, revision: 1 })?.max.x).toBe(1);
        position[3] = 5;
        expect(geometryBounds3D({ type: "buffer", position, revision: 1 })?.max.x).toBe(1);
        expect(geometryBounds3D({ type: "buffer", position, revision: 2 })?.max.x).toBe(5);
    });

    it("is a computed surface's too, once it says what it reads", () => {
        const land = (height: number, more: object) => Geo.parametric({ segments: 4, vertex: (u, v) => [u, height * v, 0], ...more });
        expect(geometryBounds3D(land(2, {}))).toBeNull();
        const box = geometryBounds3D(land(2, { changes: [2] }));
        expect(box).toEqual({ min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 2, z: 0 } });
        expect(geometryBounds3D(land(2, { changes: [2] }))).toBe(box);
        expect(geometryBounds3D(land(3, { changes: [3] }))?.max.y).toBe(3);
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
        expect(instancesBox3(UNIT, { positions: [] })).toBeNull();
    });

    it("is the same around places given as flat arrays", () => {
        const places = [{ position: [1, 2, 3], rotation: [30, 0, 45], scale: 2 }, { position: [-4, 0, 1], rotation: [0, 90, 0], scale: 0.5 }] as const;
        const flat = (scales: number[]) => ({ positions: places.flatMap((p) => [...p.position]), rotations: places.flatMap((p) => [...p.rotation]), scales });
        expect(instancesBox3(UNIT, flat([2, 0.5]))).toEqual(instancesBox3(UNIT, places));
        expect(instancesBox3(UNIT, flat([2, 2, 2, 0.5, 0.5, 0.5]))).toEqual(instancesBox3(UNIT, places));
    });
});
