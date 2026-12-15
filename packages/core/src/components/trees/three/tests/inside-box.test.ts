import { describe, expect, it } from "vitest";

import { documentDuration, type CommandSpec, type CompositionDocument } from "@/document/types";
import { Registry } from "@/document/registry";
import { ClipInstance } from "@/runtime/clip-instance";
import { runtimeScope } from "@/runtime/document.fixtures";
import { Scene3D } from "@/render3d/scene3d";
import { Box3D, Group3D, Plane3D } from "@/components/builtins/three/three";
import { Node3D } from "@/components/trees/three/node3d";
import { attached } from "@/components/trees/node/node.fixtures";
import { component3d } from "@/components/factory/component3d";
import { Types } from "@/components/factory/types";
import type { NodeOf } from "@/components/factory/api";

/** A box that keeps a room for its children: its size, less a wall all round, and no lid. */
const WALL = 0.1;
const Tank = component3d({
    key: "tankBox",
    state: {
        width: Types.extent(2),
        height: Types.extent(1),
        depth: Types.extent(2),
    },
    commands: {
        resizeTo: { args: ["width", "height", "depth"] },
    },
    inside: (s) => ({ width: s.width - 2 * WALL, height: s.height - WALL, depth: s.depth - 2 * WALL, center: [0, WALL / 2, 0] }),
});
type Tank = NodeOf<typeof Tank>;

/** What a component's render sees of its extents. */
const seen: Record<string, number>[] = [];
const Water = component3d({
    key: "tankWater",
    state: {
        width: Types.extent(1),
        height: Types.extent(1),
        depth: Types.extent(1),
        level: Types.number(1),
    },
    render: (_ctx, s) => {
        seen.push({ width: s.width, height: s.height, depth: s.depth });
    },
});
type Water = NodeOf<typeof Water>;

function placed(root: Node3D): unknown[] {
    const scene = new Scene3D();
    root.render(scene);
    return scene.ops().flatMap((op) => (op.kind === "push" ? [op.transform?.position] : []));
}

const sizeOf = (node: { width: unknown; height: unknown; depth?: unknown }) => [node.width, node.height, node.depth];

describe("an inside box", () => {
    it("is what a filling extent spans, on its own axis", () => {
        const box = new Box3D({ width: "fill", height: 0.5, depth: "fill" });
        new Tank({ width: 3, height: 2, depth: 4, children: [box] });
        expect(sizeOf(box)).toEqual([3 - 2 * WALL, 0.5, 4 - 2 * WALL]);
    });

    it("is followed live: resizing the parent resizes the child", () => {
        const box = new Box3D({ width: "fill", height: "fill", depth: "fill" });
        const tank = new Tank({ children: [box] }) as Tank;
        tank.set({ width: 5, height: 3 } as never);
        expect(sizeOf(box)).toEqual([5 - 2 * WALL, 3 - WALL, 2 - 2 * WALL]);
    });

    it("hands a component's render the number it fills to", () => {
        seen.length = 0;
        const water = new Water({ width: "fill", depth: "fill", height: 0.4 });
        const tank = attached(new Tank({ width: 3, children: [water] }) as Tank);
        tank.set({ depth: 6 } as never);
        placed(tank);
        expect(seen.at(-1)).toEqual({ width: 3 - 2 * WALL, height: 0.4, depth: 6 - 2 * WALL });
    });

    it("puts a child that fills an axis on the box's centre there, its own coordinate an offset", () => {
        const filled = new Box3D({ height: "fill", x: 0.3, y: 0.2 });
        const sized = new Box3D({ height: 1, x: 0.3, y: 0.2 });
        const [, a, b] = placed(new Tank({ children: [filled, sized] }) as Tank);
        expect(a).toEqual({ x: 0.3, y: WALL / 2 + 0.2, z: 0 });
        expect(b).toEqual({ x: 0.3, y: 0.2, z: 0 });
    });

    it("reads one unit where no parent keeps one", () => {
        const plane = new Plane3D({ width: "fill" });
        new Group3D({ children: [plane] });
        expect(plane.width).toBe(1);
        expect(new Plane3D({ width: "fill" }).width).toBe(1);
    });

    it("lets a filling child keep a box of its own for the next one down", () => {
        const inner = new Box3D({ width: "fill" });
        const middle = new Tank({ width: "fill", children: [inner] });
        new Tank({ width: 4, children: [middle] });
        expect(inner.width).toBeCloseTo(4 - 4 * WALL);
    });

    it("stops filling once a number is written", () => {
        const box = new Box3D({ width: "fill" });
        const tank = new Tank({ children: [box] }) as Tank;
        box.set({ width: 0.7 } as never);
        tank.set({ width: 9 } as never);
        expect(box.width).toBe(0.7);
        expect(placed(tank)[1]).toEqual({ x: 0, y: 0, z: 0 });
    });
});

describe("an extent entry", () => {
    it("takes its axis from its key, or says it", () => {
        expect(() => component3d({ key: "badExtent", state: { across: Types.extent(1) } })).toThrow(/says its axis/);
        const Slab = component3d({ key: "slabExtent", state: { across: Types.extent(1, { axis: "z" }) } });
        const slab = new Slab({ across: "fill" });
        new Tank({ depth: 3, children: [slab] });
        expect(slab.across).toBe(3 - 2 * WALL);
    });

    it("tells a host it is an extent, and along which axis", () => {
        const registry = new Registry({ nodes: [Tank] });
        expect(registry.describe("tankBox")?.properties?.depth).toMatchObject({ kind: "extent", axis: "z" });
        expect(new Registry().describe("box3d")?.properties?.width).toMatchObject({ kind: "extent", axis: "x" });
    });

    it("tweens to fill toward the live size, and fills from there on", () => {
        const box = new Box3D({ width: 1 });
        const tank = attached(new Tank({ width: 3.2, children: [box] }) as Tank);
        const stepper = box.to({ data: { width: "fill" } as never, duration: 1 })._stepper();
        stepper.seek(0.5);
        expect(box.width).toBeCloseTo(2);
        stepper.seek(1);
        tank.set({ width: 5.2 } as never);
        expect(box.width).toBeCloseTo(5);
    });
});

describe("in a composition", () => {
    const registry = () => new Registry({ nodes: [Tank, Water] });

    function clip(commands: CommandSpec[]): (t: number) => { tank: Tank; water: Water } {
        const doc: CompositionDocument = {
            kind: "composition",
            nodes: [
                { id: "view", type: "canvas3d", parentId: null, layerOrder: 0, props: { width: 400, height: 300 } },
                { id: "tank", type: "tankBox", parentId: "view", layerOrder: 0, props: { width: 2, height: 1, depth: 2 } },
                { id: "water", type: "tankWater", parentId: "tank", layerOrder: 0, props: { width: "fill", height: "fill", depth: "fill" } },
            ],
            commands,
        };
        const instance = new ClipInstance(doc, documentDuration(doc), runtimeScope({ registry: registry() }));
        instance.build();
        return (t) => {
            instance.evaluateAt(t);
            const view = instance.canvas.children[0] as unknown as { _allChildren: unknown[] };
            const tank = view._allChildren.find((c) => c instanceof Node3D) as Tank;
            return { tank, water: tank.children[0] as unknown as Water };
        };
    }

    const resize: CommandSpec = { id: "grow", type: "resizeTo", targetId: "tank", at: 0, duration: 2, args: { width: 4, height: 3, depth: 2 } };

    it("follows the parent's resize command frame by frame", () => {
        const at = clip([resize]);
        expect(sizeOf(at(1).water)).toEqual([3 - 2 * WALL, 2 - WALL, 2 - 2 * WALL]);
        expect(sizeOf(at(2).water)).toEqual([4 - 2 * WALL, 3 - WALL, 2 - 2 * WALL]);
    });

    it("reports the keyword, not the number, as what the row holds", () => {
        const doc: CompositionDocument = {
            kind: "composition",
            nodes: [
                { id: "view", type: "canvas3d", parentId: null, layerOrder: 0, props: { width: 400, height: 300 } },
                { id: "tank", type: "tankBox", parentId: "view", layerOrder: 0, props: {} },
                { id: "water", type: "tankWater", parentId: "tank", layerOrder: 0, props: { width: "fill", height: 0.3 } },
            ],
            commands: [],
        };
        const instance = new ClipInstance(doc, documentDuration(doc), runtimeScope({ registry: registry() }));
        instance.build();
        instance.evaluateAt(0);
        expect(instance.baselineProps("water")).toMatchObject({ width: "fill", height: 0.3 });
    });

    it("fills again when a seek goes back before a command that fixed its size", () => {
        const fix: CommandSpec = { id: "fix", type: "to", targetId: "water", at: 3, duration: 1, args: { width: 0.5 } };
        const at = clip([resize, fix]);
        expect(at(5).water.width).toBe(0.5);
        expect(at(1).water.width).toBeCloseTo(3 - 2 * WALL);
        expect(at(2).water.width).toBeCloseTo(4 - 2 * WALL);
    });
});
