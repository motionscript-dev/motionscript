import { describe, expect, it } from "vitest";
import { Graphics3D, Scene3D, Solid, type FlatInstances3D, type RenderIssue, type Transform3D } from "@motionscript/core";

import { encodeScene3D, GeometryTable } from "../encode";

const box = Solid.box();
const row = (n: number, up = 0): Transform3D[] => Array.from({ length: n }, (_, i) => ({ position: [i, up, 0] }));
const trees = (instances: Transform3D[] | FlatInstances3D, colors?: string[]) => new Graphics3D().instances(box, { instances, colors, material: { fill: "white" } } as never);

/** How many words each of the frames is, drawn one after another by the same renderer. */
const sizes = (frames: Graphics3D[]) => {
    const table = new GeometryTable();
    return frames.map((g) => encodeScene3D(new Scene3D().draw(g), { unsupported: new Set() }, undefined, table).length);
};

describe("a list of copies", () => {
    it("is sent once, drawn again by the same op or by one that says the same", () => {
        const kept = trees(row(500));
        const [first, again, afresh] = sizes([kept, kept, trees(row(500))]);
        expect(first).toBeGreaterThan(2000);
        expect(again).toBeLessThan(200);
        expect(afresh).toBe(again);
    });

    it("is sent again when a place or a colour in it changes", () => {
        const [, still, moved, dyed] = sizes([trees(row(50)), trees(row(50)), trees(row(50, 1)), trees(row(50, 1), ["red"])]);
        // A place is four words: which of its parts it has, and where it is.
        expect(moved).toBe(still + 3 + 50 * 4);
        expect(dyed).toBe(moved + 4);
    });

    it("is kept again once it stops moving", () => {
        const still = sizes([...Array.from({ length: 10 }, (_, i) => trees(row(50, i))), ...Array.from({ length: 30 }, () => trees(row(50, 9)))]);
        expect(still.slice(1, 10).every((n) => n > 200)).toBe(true);
        expect(still.at(-1)).toBeLessThan(200);
    });

    it("is as many numbers as it has, given flat, and as well kept", () => {
        const flat = (up: number): FlatInstances3D => ({ positions: Array.from({ length: 150 }, (_, i) => (i % 3 === 1 ? up : i)), rotations: new Float32Array(150), scales: new Float32Array(50).fill(1) });
        const [, still, moved, bare] = sizes([trees(flat(0)), trees(flat(0)), trees(flat(1)), trees({ positions: flat(1).positions })]);
        expect(moved).toBe(still + 5 + 150 + 150 + 50);
        expect(bare).toBe(moved - 200);
    });

    it("says what is wrong with it each frame", () => {
        const table = new GeometryTable(), wrong = trees([{ shadow: "both" } as never]);
        for (let i = 0; i < 3; i++) {
            const issues: RenderIssue[] = [];
            encodeScene3D(new Scene3D().draw(wrong), { unsupported: new Set(), issues }, undefined, table);
            expect(issues.map((x) => x.feature)).toEqual(["mesh:shadow"]);
        }
    });
});
