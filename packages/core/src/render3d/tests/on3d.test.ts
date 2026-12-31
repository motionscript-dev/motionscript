import { describe, expect, it } from "vitest";
import type { RenderIssue } from "@/render/render-issue";
import type { BufferGeometry3D } from "@/render3d/geometry";
import { Graphics3D } from "@/render3d/graphics3d";
import { applyMatrix4, multiply4, transformMatrix4, type Matrix4 } from "@/render3d/matrix4";
import { lerpOn3D, type Meshes3D, type On3D } from "@/render3d/on3d";
import { forEachPlaced3D } from "@/render3d/place3d";
import { Scene3D, type Scene3DOp } from "@/render3d/scene3d";
import type { Transform3D } from "@/render3d/transform";

/** A closed box, its faces turned out, its middle at `up`. */
function block(w: number, h: number, d = w, up = 0): BufferGeometry3D {
    const position: number[] = [];
    for (let side = 0; side < 6; side++) {
        const axis = side >> 1, sign = side & 1 ? 1 : -1, corners = [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]];
        for (const [a, b] of sign > 0 ? corners : corners.reverse()) {
            const p = [0, 0, 0];
            p[axis] = sign; p[(axis + 1) % 3] = a; p[(axis + 2) % 3] = b;
            position.push(p[0] * w / 2, p[1] * h / 2 + up, p[2] * d / 2);
        }
    }
    return { type: "buffer", position };
}
function ball(r: number, n = 40): BufferGeometry3D {
    const position: number[] = [], index: number[] = [];
    for (let j = 0; j <= n; j++) for (let i = 0; i <= n * 2; i++) { const a = Math.PI * j / n, b = Math.PI * i / n; position.push(r * Math.sin(a) * Math.cos(b), r * Math.cos(a), -r * Math.sin(a) * Math.sin(b)); }
    for (let j = 0; j < n; j++) for (let i = 0; i < n * 2; i++) { const a = j * (n * 2 + 1) + i, c = a + n * 2 + 1; index.push(a, c, a + 1, a + 1, c, c + 1); }
    return { type: "buffer", position, index };
}
const meshes: Meshes3D = { geometry: (g) => (g.type === "buffer" ? g : null), model: () => null };

type Tree = { id: string; at?: Transform3D; draws?: (g: Graphics3D) => void; in?: Tree[] };
const box = (g: BufferGeometry3D, at: Transform3D = {}) => (to: Graphics3D) => void to.mesh(g, { fill: "#fff", ...at });
function sceneOf(...trees: Tree[]): Scene3D {
    const scene = new Scene3D();
    const add = (t: Tree) => {
        scene.begin({ id: t.id, transform: t.at ?? {} });
        if (t.draws) { const g = new Graphics3D(); t.draws(g); scene.draw(g); }
        t.in?.forEach(add);
        scene.end();
    };
    trees.forEach(add);
    return scene;
}
/** The corners of what node `id` draws, in the world, once all is put down. */
function corners(scene: Scene3D, id: string): number[][] {
    const out: number[][] = [];
    forEachPlaced3D(scene._settle(meshes), (op, world, inside) => {
        if (op.kind !== "mesh" || inside.at(-1) !== id) return;
        const at = multiply4(world, transformMatrix4(op.transform, world)) as Matrix4, p = (op.geometry as BufferGeometry3D).position;
        for (let i = 0; i < p.length; i += 3) { const v = applyMatrix4(at, { x: p[i], y: p[i + 1], z: p[i + 2] }); out.push([v.x, v.y, v.z]); }
    });
    return out;
}
const low = (scene: Scene3D, id: string) => Math.min(...corners(scene, id).map((c) => c[1]));
const said = (scene: Scene3D): string[] => scene._settle(meshes).issues.map((i: RenderIssue) => `${i.nodeId}: ${i.message}`);
const put = (scene: Scene3D, id: string) => (scene._settle(meshes).ops().find((op) => op.kind === "push" && op.transform?.key === id) as Extract<Scene3DOp, { kind: "push" }>).transform!;

const TABLE: Tree = { id: "table", at: { position: [0, 1, 0] }, draws: box(block(4, 0.2)) };

describe("what stands on something", () => {
    it("touches with its lowest point, whatever turns and scales it, from above and from below", () => {
        for (const at of [{}, { rotation: [30, 20, 45] }, { scale: [1, 3, 1] }, { rotation: [0, 0, 90], scale: 0.5 }] as Transform3D[]) for (const y of [5, 1, -3]) {
            const scene = sceneOf(TABLE, { id: "cup", at: { ...at, position: [0.5, y, 0.3], on: { node: "table" } }, draws: box(block(0.3, 0.6)) });
            expect(low(scene, "cup")).toBeCloseTo(1.1, 6);
            expect(put(scene, "cup").position).toMatchObject({ x: 0.5, z: 0.3 });
            expect(scene.issues).toEqual([]);
        }
    });

    it("goes `sink` deep, and takes the children of a node as part of it", () => {
        const on: On3D = { node: "table", sink: 0.05 };
        const scene = sceneOf({ id: "chair", at: { position: [0, 3, 0], on }, draws: box(block(1, 0.1)), in: [{ id: "leg", at: { position: [0.4, -0.5, 0.4] }, draws: box(block(0.1, 1)) }] }, TABLE);
        expect(low(scene, "leg")).toBeCloseTo(1.05, 6);
    });

    it("leans with the surface, or not", () => {
        const slope: Tree = { id: "slope", at: { rotation: [0, 0, 30] }, draws: box(block(10, 0.2)) };
        const up = (upright: number) => { const m = transformMatrix4(put(sceneOf(slope, { id: "post", at: { position: [1, 4, 0], on: { node: "slope", upright } }, draws: box(block(0.2, 2)) }), "post"), null); return Math.atan2(-m[4], m[5]) * 180 / Math.PI; };
        expect(up(0)).toBeCloseTo(30, 5);
        expect(up(1)).toBeCloseTo(0, 5);
        expect(up(0.5)).toBeCloseTo(15, 5);
        // A ball touches where it leans: its middle is a radius off the slope.
        const scene = sceneOf(slope, { id: "ball", at: { position: [1, 4, 0], on: { node: "slope" } }, draws: box(ball(0.5)) }), p = put(scene, "ball").position as { x: number; y: number };
        expect(-p.x * Math.sin(Math.PI / 6) + p.y * Math.cos(Math.PI / 6)).toBeCloseTo(0.6, 2);
    });

    it("looks along another way: under a ceiling, on a wall", () => {
        const room: Tree = { id: "room", draws: (g) => { box(block(4, 0.2), { position: [0, 3, 0] })(g); box(block(0.2, 6), { position: [-2, 0, 0] })(g); } };
        const lamp = sceneOf(room, { id: "lamp", at: { position: [0, 1, 0], on: { node: "room", dir: [0, 1, 0] } }, draws: box(block(0.2, 0.5)) });
        expect(Math.max(...corners(lamp, "lamp").map((c) => c[1]))).toBeCloseTo(2.9, 6);
        const picture = sceneOf(room, { id: "picture", at: { position: [0, 1, 0], on: { node: "room", dir: [-1, 0, 0] } }, draws: box(block(0.1, 1)) });
        expect(Math.min(...corners(picture, "picture").map((c) => c[0]))).toBeCloseTo(-1.9, 6);
        expect(put(picture, "picture").quaternion).toMatchObject({ x: 0, y: 0, z: 0, w: 1 });
    });

    it("goes to the nearest point where `dir` is null", () => {
        const globe: Tree = { id: "globe", draws: box(ball(2, 80)) };
        const scene = sceneOf(globe, { id: "flag", at: { position: [3, 3, 0], on: { node: "globe", dir: null } }, draws: box(block(0.1, 1, 0.1, 0.5)) });
        const { x, y, z } = put(scene, "flag").position as { x: number; y: number; z: number };
        expect(Math.hypot(x, y, z)).toBeCloseTo(2, 2);
        expect(x).toBeCloseTo(y, 2);
        const m = transformMatrix4(put(scene, "flag"), null);
        expect(m[4]).toBeCloseTo(Math.SQRT1_2, 1);
        expect(m[5]).toBeCloseTo(Math.SQRT1_2, 1);
    });

    it("stands on what stands on something, whichever is written first, and moves with a group", () => {
        const stack = (order: number[], turn = 0) => {
            const all: Tree[] = [TABLE, { id: "a", at: { position: [0, 9, 0], on: { node: "table" } }, draws: box(block(1, 0.5)) }, { id: "b", at: { position: [0.2, 9, 0], on: { node: "a" } }, draws: box(block(0.5, 0.5)) }];
            return sceneOf({ id: "all", at: { rotation: [0, turn, 0], position: [turn, 0, 0] }, in: order.map((i) => all[i]) });
        };
        for (const order of [[0, 1, 2], [2, 1, 0], [1, 2, 0]]) for (const turn of [0, 40]) {
            const scene = stack(order, turn);
            expect(low(scene, "b")).toBeCloseTo(1.6, 6);
            expect(scene.issues).toEqual([]);
        }
    });

    it("is no part of what it stands on, nor is another that stands there", () => {
        const scene = sceneOf({ ...TABLE, in: ["a", "b"].map((id) => ({ id, at: { position: [0, 2, 0], on: { node: "table" } }, draws: box(block(0.5, 0.5)) })) });
        expect(low(scene, "a")).toBeCloseTo(1.1, 6);
        expect(low(scene, "b")).toBeCloseTo(1.1, 6);
    });

    it("is one mesh of a drawing too, on a geometry in the same space", () => {
        const land = block(4, 1);
        const scene = sceneOf({ id: "n", at: { position: [0, 5, 0] }, draws: (g) => g.mesh(ball(0.25), { fill: "#fff", position: [0.3, 0, 0], on: { geometry: land } }) });
        expect(low(scene, "n")).toBeCloseTo(5.5, 6);
        const op = scene.ops().find((o) => o.kind === "mesh") as Extract<Scene3DOp, { kind: "mesh" }>;
        expect(op.transform).not.toHaveProperty("on");
    });
});

describe("what finds nothing to stand on", () => {
    const thing = (on: On3D, more: Transform3D = {}): Tree => ({ id: "thing", at: { position: [0, 3, 0], ...more, on }, draws: box(block(1, 1)) });

    it("stays at its position and says why", () => {
        const cases: [Scene3D, string][] = [
            [sceneOf(TABLE, thing({ node: "tabel" })), 'no node here has that id'],
            [sceneOf(TABLE, thing({ node: "table" }, { position: [9, 3, 0] })), "lies along"],
            [sceneOf(TABLE, thing({ node: "thing" })), "draws nothing else"],
            [sceneOf(TABLE, thing({ node: "table", part: "leg" })), 'called "leg"'],
            [sceneOf(TABLE, thing({ node: "table", dir: [0, 0, 0] })), "no length"],
            [sceneOf(TABLE, thing({})), "names nothing"],
            [sceneOf(thing({ geometry: { type: "gpu" } as never })), "only the GPU"],
        ];
        for (const [scene, words] of cases) {
            expect(said(scene)).toEqual([expect.stringContaining(words)]);
            expect(put(scene, "thing")).not.toHaveProperty("on");
        }
        expect(put(cases[0][0], "thing").position).toEqual([0, 3, 0]);
    });

    it("says that two stand on each other", () => {
        const scene = sceneOf({ id: "a", at: { on: { node: "b" } }, draws: box(block(1, 1)) }, { id: "b", at: { on: { node: "a" } }, draws: box(block(1, 1)) });
        expect(said(scene)).toEqual([expect.stringContaining("in turn")]);
    });

    it("waits for a mesh that isn't here, and costs a scene without any nothing", () => {
        const scene = sceneOf(TABLE, thing({ src: "rock.glb" }));
        expect(said(scene)).toEqual([]);
        expect(put(scene, "thing").on).toEqual({ src: "rock.glb" });
        const plain = sceneOf(TABLE), ops = plain.ops();
        expect(plain._settle({ geometry: () => { throw new Error("asked"); }, model: () => null }).ops()).toBe(ops);
    });
});

describe("tweening `on`", () => {
    it("moves how it stands on one thing, and changes to another at the end", () => {
        expect(lerpOn3D({ node: "a", sink: 0 }, { node: "a", sink: 1, upright: 1 }, 0.5)).toMatchObject({ node: "a", sink: 0.5, upright: 0.5 });
        expect(lerpOn3D({ node: "a" }, { node: "b" }, 0.5)).toEqual({ node: "a" });
        expect(lerpOn3D({ node: "a" }, undefined, 1)).toBeUndefined();
    });
});
