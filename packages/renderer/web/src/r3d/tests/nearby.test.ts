import { describe, expect, it } from "vitest";
import {
    applyMatrix4, Graphics3D, invert4, multiply4, Scene3D, transformMatrix4,
    type BufferGeometry3D, type Matrix4, type RenderIssue, type ScatterGiven3D, type ScatterMask3D, type Transform3D,
} from "@motionscript/core";

import { encodeScene3D } from "../encode";
import { GeometryTable } from "../geometry-table";

/** A closed box, its faces turned out. */
function block(w: number, h: number, d = w): BufferGeometry3D {
    const position: number[] = [];
    for (let side = 0; side < 6; side++) {
        const axis = side >> 1, sign = side & 1 ? 1 : -1, corners = [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]];
        for (const [a, b] of sign > 0 ? corners : corners.reverse()) {
            const p = [0, 0, 0];
            p[axis] = sign; p[(axis + 1) % 3] = a; p[(axis + 2) % 3] = b;
            position.push(p[0] * w / 2, p[1] * h / 2, p[2] * d / 2);
        }
    }
    return { type: "buffer", position: Float32Array.from(position) };
}
const FLOOR: BufferGeometry3D = { type: "buffer", position: Float32Array.from([-2, 0, -2, -2, 0, 2, 2, 0, 2, -2, 0, -2, 2, 0, 2, 2, 0, -2]) };
const PEBBLE = block(0.2, 0.1), BLADE = block(0.02, 0.2);

const stones: ScatterGiven3D = { on: FLOOR, things: { geometry: PEBBLE, fill: "#888" }, count: 12, spacing: 0.3, turn: 0, seed: 4 } as never;
const grass = (mask: ScatterMask3D | ScatterMask3D[] | undefined, more: object = {}) => ({ on: FLOOR, things: { geometry: BLADE, fill: "#4a4" }, density: 150, turn: 0, mask, ...more });

const node = (key: string, draw: (g: Graphics3D) => void, transform: Transform3D = {}) => ({ key, draw, transform });
type Node = ReturnType<typeof node>;
function sceneOf(...nodes: Node[]): Scene3D {
    const scene = new Scene3D();
    for (const { key, draw, transform } of nodes) {
        const g = new Graphics3D();
        draw(g);
        scene.begin({ id: key, transform });
        scene.draw(g);
        scene.end();
    }
    return scene;
}
/** Where the copies of each scatter stand in the world, in the order they are drawn. */
function placed(scene: Scene3D, table = new GeometryTable()): { at: number[][][]; issues: RenderIssue[]; of: unknown[] } {
    const issues: RenderIssue[] = [];
    encodeScene3D(scene, { unsupported: new Set(), issues }, undefined, table);
    const slots = [...(table.scatters as unknown as { slots: Map<string, { of: { sets: { count: number; data: Float32Array }[] } }> }).slots].filter(([key]) => !key.includes("near|") && !key.startsWith("rest|"));
    return { issues, of: slots.map(([, { of }]) => of), at: slots.map(([, { of }]) => of.sets.flatMap(({ count, data }) => Array.from({ length: count }, (_, i) => [...data.subarray(i * 12, i * 12 + 4)]))) };
}
/** From the outside of a pebble of `stones`, across the floor. */
const gap = (blade: number[], pebbles: number[][]) => Math.min(...pebbles.map((p) => Math.hypot(blade[0] - p[0], blade[2] - p[2]) - Math.hypot(0.1, 0.1) * p[3]));

describe("a mask near another scatter", () => {
    it("keeps copies out of the others, or beside them", () => {
        const [free, out, by] = [undefined, { near: stones, radius: 0, outside: true }, { near: stones, radius: 0.1 }].map((mask) => {
            const { at: [pebbles, blades], issues } = placed(sceneOf(node("a", (g) => { g.scatter(stones); g.scatter(grass(mask)); })));
            expect(issues).toEqual([]);
            expect(pebbles).toHaveLength(12);
            return { blades, gaps: blades.map((b) => gap(b, pebbles)) };
        });
        expect(free.gaps.some((d) => d < -0.01)).toBe(true);
        expect(Math.min(...out.gaps)).toBeGreaterThan(-1e-4);
        expect(Math.max(...by.gaps)).toBeLessThan(0.1 + 1e-4);
        expect(Math.min(...by.gaps)).toBeLessThan(0);
        // It only takes some away: the rest stand where they stood.
        const all = new Set(free.blades.map(String));
        expect(out.blades.every((b) => all.has(String(b)))).toBe(true);
        expect(out.blades.length).toBe(free.gaps.filter((d) => d > 0).length);
    });

    it("fades over `soft`, and is one of `any`", () => {
        const count = (mask: ScatterMask3D) => placed(sceneOf(node("a", (g) => { g.scatter(stones); g.scatter(grass(mask)); }))).at[1].length;
        const sharp = count({ near: stones, radius: 0.1 }), soft = count({ near: stones, radius: 0.1, soft: 0.2 });
        expect(soft).not.toBe(sharp);
        expect(count({ any: [{ near: stones, radius: 0.1 }, { circle: [0, 0], radius: 1 }] })).toBeGreaterThan(sharp);
    });

    it("names one by its node, before or after it, whatever turns either", () => {
        const turned = { position: [1, 0.5, 0], rotation: [0, 30, 0] } as Transform3D, moved = { position: [0.4, 0.5, -0.3], rotation: [0, -50, 0] } as Transform3D;
        const a = node("stones", (g) => g.scatter(stones), turned), b = node("grass", (g) => g.scatter(grass({ near: "stones", radius: 0, outside: true })), moved);
        for (const order of [[a, b], [b, a]]) {
            const { at, issues } = placed(sceneOf(...order)), [pebbles, blades] = order[0] === a ? at : [at[1], at[0]];
            expect(issues).toEqual([]);
            const into = multiply4(invert4(transformMatrix4(turned, null))!, transformMatrix4(moved, null)) as Matrix4;
            const gaps = blades.map(([x, y, z, size]) => { const p = applyMatrix4(into, { x, y, z }); return gap([p.x, p.y, p.z, size], pebbles); });
            expect(gaps.length).toBeGreaterThan(300);
            expect(Math.min(...gaps)).toBeGreaterThan(-1e-3);
        }
    });

    it("places nothing again while both stand still or move as one, and again once one moves", () => {
        const table = new GeometryTable(), at = (x: number, y: number) => sceneOf(node("stones", (g) => g.scatter(stones), { position: [x, 0, 0] }), node("grass", (g) => g.scatter(grass({ near: "stones", radius: 0, outside: true })), { position: [y, 0, 0] }));
        const first = placed(at(0, 0), table).of, again = placed(at(0, 0), table).of, both = placed(at(2, 2), table).of, one = placed(at(2.5, 2), table).of;
        expect(again[1]).toBe(first[1]);
        expect(both[1]).toBe(first[1]);
        expect(one[0]).toBe(first[0]);
        expect(one[1]).not.toBe(first[1]);
        // The same places whatever was drawn before.
        expect(placed(at(0, 0), table).at).toEqual(placed(at(0, 0)).at);
    });
});

describe("a mask near what a node draws", () => {
    const wall = node("wall", (g) => g.mesh(block(1, 1), { fill: "#fff", rotation: [0, 45, 0] }), { position: [0.5, 0, 0] });

    it("measures to its surface, and inside it is nearer than any", () => {
        const { at: [out], issues } = placed(sceneOf(wall, node("grass", (g) => g.scatter(grass({ near: "wall", radius: 0.1, outside: true })))));
        const { at: [by] } = placed(sceneOf(wall, node("grass", (g) => g.scatter(grass({ near: "wall", radius: 0.1 })))));
        expect(issues).toEqual([]);
        // Off the turned square, by its own axes.
        const off = ([x, , z]: number[]) => { const r = Math.SQRT1_2, u = Math.abs((x - 0.5) * r - z * r) - 0.5, v = Math.abs((x - 0.5) * r + z * r) - 0.5; return Math.hypot(Math.max(u, 0), Math.max(v, 0)); };
        expect(Math.min(...out.map(off))).toBeGreaterThan(0.1 - 1e-6);
        expect(Math.max(...by.map(off))).toBeLessThan(0.1 + 1e-6);
        expect(by.some((p) => off(p) === 0)).toBe(true);
        expect(out.length + by.length).toBe(placed(sceneOf(node("grass", (g) => g.scatter(grass(undefined))))).at[0].length);
    });
});

describe("a mask near nothing", () => {
    const said = (...nodes: Node[]) => placed(sceneOf(...nodes)).issues.filter((i) => i.feature === "3d:scatter:near").map((i) => i.message);

    it("says so, and lets nothing or all through", () => {
        expect(said(node("a", (g) => g.scatter(grass({ near: "stoens", radius: 1 }))))).toEqual([expect.stringContaining('"stoens", and no node has that id')]);
        expect(said(node("a", (g) => g.scatter(grass({ near: { ...stones }, radius: 1 }))))).toEqual([expect.stringContaining("no scatter here was given")]);
        const { at } = placed(sceneOf(node("a", (g) => g.scatter(grass({ near: "stoens", radius: 1, outside: true })))));
        expect(at[0].length).toBeGreaterThan(300);
    });

    it("says that two wait for each other, or one for itself", () => {
        const waits = (id: string, of: string) => node(id, (g) => g.scatter(grass({ near: of, radius: 0, outside: true }, { count: 20, density: undefined })));
        expect(said(waits("a", "b"), waits("b", "a"))).toEqual(["b", "a"].map((of) => expect.stringContaining(`"${of}", whose own mask waits`)));
        expect(said(waits("a", "a"))).toEqual([expect.stringContaining("near` itself")]);
    });
});
