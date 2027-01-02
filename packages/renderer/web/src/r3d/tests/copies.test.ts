import { describe, expect, it } from "vitest";
import { Graphics3D, Scene3D, Solid, withTheme, type FlatInstances3D, type RenderIssue, type Transform3D } from "@motionscript/core";

import { encodeScene3D } from "../encode";
import { GeometryTable } from "../geometry-table";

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

    it("is compared once with an op that says the same, which is known after", () => {
        let reads = 0;
        const list = row(50), kept = trees(new Proxy(list, { get: (of, key) => { if (key === "0") reads++; return Reflect.get(of, key) as unknown; } }));
        reads = 0;
        sizes([trees(row(50)), kept]);
        const once = reads;
        reads = 0;
        sizes([trees(row(50)), kept, kept, kept]);
        expect([once > 0, reads]).toEqual([true, once]);
    });

    it("is sent again when another theme gives its colours", () => {
        const kept = trees(row(50), ["accent"]), table = new GeometryTable();
        const sent = (accent: string) => withTheme({ colors: { accent } }, () => { encodeScene3D(new Scene3D().draw(kept), { unsupported: new Set() }, undefined, table); return table.copies.sent; });
        expect([sent("red"), sent("red"), sent("blue"), sent("blue")]).toEqual([1, 0, 1, 0]);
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

    it("is sent again when it was changed in place, whatever a place is written as", () => {
        const at = [1, 2, 3], turn = { x: 0, y: 0, z: 0 }, size = { x: 1, y: 1, z: 1 }, dye = ["red", "blue"];
        const list: Transform3D[] = [{ position: at, rotation: turn, scale: size } as never, { quaternion: { x: 0, y: 0, z: 0, w: 1 }, lookAt: [0, 1, 0], scale: 2, visible: false } as never];
        const flat = { positions: new Float32Array(300), rotations: new Float32Array(300), scales: new Float32Array(100).fill(1) };
        const table = new GeometryTable();
        const sent = (g: Graphics3D) => { encodeScene3D(new Scene3D().draw(g), { unsupported: new Set() }, undefined, table); return table.copies.sent; };
        const changes: (() => void)[] = [() => { at[1] = 9; }, () => { turn.z = 1; }, () => { size.x = 2; }, () => { dye[1] = "green"; }, () => { list[1].visible = true; }, () => { (list[1] as { scale: number }).scale = 3; }, () => { list.pop(); dye.pop(); }];
        expect([sent(trees(list, dye)), sent(trees(list, dye))]).toEqual([1, 0]);
        for (const change of changes) {
            change();
            expect([sent(trees(list, dye)), sent(trees(list, dye))]).toEqual([1, 0]);
        }
        for (const change of [() => {}, () => { flat.positions[299] = 1; }, () => { flat.rotations[0] = 1; }, () => { flat.scales[50] = 2; }]) {
            change();
            expect([sent(trees(flat)), sent(trees(flat))]).toEqual([1, 0]);
        }
    });

    it("is sent again when its last copy changes, where all are written alike", () => {
        const last = { position: [1, 2, 3], rotation: [10, 20, 30], scale: 1 } as Record<string, unknown>;
        const list = [...Array.from({ length: 20 }, (_, i) => ({ position: [i, 0, 0], rotation: [0, i, 0], scale: 2 })), last] as unknown as Transform3D[];
        const table = new GeometryTable();
        const sent = () => { encodeScene3D(new Scene3D().draw(trees(list)), { unsupported: new Set() }, undefined, table); return table.copies.sent; };
        expect([sent(), sent()]).toEqual([1, 0]);
        const changes: Record<string, unknown>[] = [
            { position: [1, 2, 4] }, { rotation: [10, 20, 31] }, { scale: 3 }, { scale: [3, 3, 4] }, { scale: { x: 1, y: 2, z: 3 } }, { position: [1] },
            { rotation: undefined }, { quaternion: { x: 0, y: 0, z: 0, w: 1 } }, { lookAt: [0, 0, 0] }, { visible: false }, { scale: undefined }, { position: undefined },
        ];
        for (const change of changes) {
            Object.assign(last, change);
            expect([change, sent(), sent()]).toEqual([change, 1, 0]);
        }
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
