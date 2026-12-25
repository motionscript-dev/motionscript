import type { LitMaterial3D } from "@/render3d/material";
import { describe, expect, it } from "vitest";

import { documentDuration, type CommandSpec, type CompositionDocument } from "@/document/types";
import { ClipInstance } from "@/runtime/clip-instance";
import { runtimeScope } from "@/runtime/document.fixtures";
import { Scene3D } from "@/render3d/scene3d";
import { fieldOfView3D, type PerspectiveCameraData3D } from "@/render3d/camera";
import { Box3D, Group3D } from "@/components/builtins/three/three";
import type { Canvas3D } from "@/components/builtins/three/canvas3d";
import { Node3D, type ChildSpace3D } from "@/components/trees/three/node3d";
import type { Node2D } from "@/components/trees/2d/node2d";
import { component2d } from "@/components/factory/component2d";
import { component3d } from "@/components/factory/component3d";

interface Built {
    view: Canvas3D;
    box: Box3D;
}

function after(commands: CommandSpec[], at: number, props: Record<string, Record<string, unknown>> = {}): Built {
    const doc: CompositionDocument = {
        kind: "composition",
        nodes: [
            { id: "view", type: "canvas3d", parentId: null, layerOrder: 0, props: { width: 400, height: 300, ...props.view } },
            { id: "box", type: "box3d", parentId: "view", layerOrder: 0, props: { x: 1, ...props.box } },
        ],
        commands,
    };
    const instance = new ClipInstance(doc, documentDuration(doc), runtimeScope());
    instance.build();
    instance.evaluateAt(at);
    const view = instance.canvas.children[0] as Canvas3D;
    const [box] = view._allChildren.filter((c) => c instanceof Node3D) as unknown as [Box3D];
    return { view, box };
}

function command(type: string, targetId: string, args: Record<string, unknown>): CommandSpec {
    return { id: `${type}-${targetId}`, type, targetId, at: 0, duration: 1, args };
}

const drawn = (view: Canvas3D) => (view as unknown as { _scene3D(): Scene3D | null })._scene3D();

describe("a 3D node's own commands", () => {
    it("moves along the axes it is given and leaves the rest", () => {
        const { box } = after([command("moveTo", "box", { y: 4, z: -2 })], 0.5);
        expect([box.x, box.y, box.z]).toEqual([1, 2, -1]);
    });

    it("turns about the axes it is given", () => {
        const { box } = after([command("rotateTo", "box", { rotationY: 180 })], 0.5, { box: { rotationX: 30 } });
        expect([box.rotationX, box.rotationY, box.rotationZ]).toEqual([30, 90, 0]);
    });

    it("tweens a material layer's strength and amounts with materialTo", () => {
        const dirt = (strength: number, amount: number) => [{ where: "bottom", strength, changes: [{ slot: "roughness", amount }] }];
        const { box } = after([command("materialTo", "box", { layers: dirt(1, 0.8) })], 0.5, { box: { material: { layers: dirt(0, 0) } } });
        expect((box.material as LitMaterial3D).layers).toEqual([{ where: "bottom", strength: 0.5, spread: 0.5, scale: 4, seed: 0, changes: [{ slot: "roughness", amount: 0.4 }] }]);
    });

    it("brings a group up from nothing with materialTo, and changes one that is there value by value", () => {
        const from = { roughness: 0.5, material: { sheen: { amount: 0, roughness: 0.4 } } };
        const { box } = after([command("materialTo", "box", { roughness: 1, coat: { roughness: 0.1 }, sheen: { amount: 1 } })], 0.5, { box: from });
        expect(box.roughness).toBe(0.75);
        expect(box.material).toEqual({ sheen: { amount: 0.5, roughness: 0.4 }, coat: { amount: 0.5, roughness: 0.1 } });
    });

    it("changes one part with materialTo, from what the mesh is made of", () => {
        const { box } = after([command("materialTo", "box", { part: "top", fill: "#ffffff", roughness: 0 })], 0.5, { box: { fill: "#000000", roughness: 0.8 } });
        expect(box.parts).toEqual({ top: { fill: [0.5, 0.5, 0.5, 1], roughness: 0.4 } });
        expect(box.roughness).toBe(0.8);
    });

    it("starts a value the mesh doesn't state at what it is drawn as", () => {
        const halfway = (args: Record<string, unknown>) => after([command("to", "box", args)], 0.5, { box: {} }).box;
        expect(halfway({ opacity: 0 }).opacity).toBe(0.5);
        expect(halfway({ roughness: 0 }).roughness).toBe(0.5);
        expect(halfway({ metalness: 1 }).metalness).toBe(0.5);
        expect(halfway({ emissionStrength: 3 }).emissionStrength).toBe(2);
        expect(halfway({ emission: "#ffffff" }).emission).toEqual([0.5, 0.5, 0.5, 1]);
        // Nothing says what an unset one of these is: it changes at the end.
        expect(halfway({ segments: 3 }).segments).toBeUndefined();
    });

    it("starts metalness at all a picture of it shows, and one more of it changes nothing", () => {
        const material = { maps: { orm: "orm.png" } };
        const metalness = (type: string, args: Record<string, unknown>, at: number) => after([command(type, "box", args)], at, { box: { material } }).box.metalness;
        for (const [type, args] of [["to", { metalness: 1 }], ["materialTo", { metalness: 1 }]] as const) {
            for (const at of [0.001, 0.5, 1]) expect(metalness(type, args, at), `${type} at ${at}`).toBe(1);
        }
        expect(metalness("to", { metalness: 0 }, 0.25)).toBe(0.75);
        const { box } = after([command("materialTo", "box", { part: "top", metalness: 1 })], 0.5, { box: { material } });
        expect((box.parts!.top as LitMaterial3D).metalness).toBe(1);
    });

    it("starts a value `material` or a part doesn't state at the mesh's own", () => {
        const props = { fill: "#0000ff", roughness: 0.5 };
        const { box } = after([command("to", "box", { material: { fill: "#ff0000", roughness: 1 } })], 0.5, { box: { ...props, material: {} } });
        expect(box.material).toEqual({ fill: [0.5, 0, 0.5, 1], roughness: 0.75 });
        const { box: other } = after([command("to", "box", { parts: { top: { roughness: 1 } } })], 0.5, { box: props });
        expect(other.parts).toEqual({ top: { roughness: 0.75 } });
    });

    it("changes a value where it is written: in `material`, when that states it", () => {
        const { box } = after([command("materialTo", "box", { roughness: 1 })], 0.5, { box: { material: { roughness: 0 } } });
        expect([box.roughness, (box.material as LitMaterial3D).roughness]).toEqual([undefined, 0.5]);
    });

    it("scales every axis by one number, an axis named beside it winning", () => {
        const { box } = after([command("scaleTo", "box", { scale: 3, scaleY: 1 })], 1);
        expect([box.scaleX, box.scaleY, box.scaleZ]).toEqual([3, 1, 3]);
    });
});

describe("framing a 3D scene", () => {
    it("swings the viewport's default camera, one axis at a time", () => {
        const { view } = after([command("orbitTo", "view", { orbit: 135 })], 0.5);
        expect(view.orbit).toBe(85);
        expect(view.elevation).toBe(20);
        expect(view.distance).toBe(8);
    });

    it("goes evenly from a focal length to a field of view and back, whichever the view had", () => {
        const seen = (view: Canvas3D) => {
            const camera = drawn(view)!.cameraDescriptor() as PerspectiveCameraData3D;
            return fieldOfView3D({ ...camera, fov: camera.fov ?? undefined }, 4 / 3);
        };
        for (const [name, props, args] of [
            ["lens to lens", { lens: 135 }, { lens: 35 }], ["lens to fov", { lens: 135 }, { fov: 40 }], ["default to fov", {}, { fov: 40 }],
            ["fov to lens", { fov: 12 }, { lens: 35 }], ["fov to fov", { fov: 12 }, { fov: 40 }],
        ] as const) {
            const wide = [0, 0.02, 0.25, 0.5, 0.75, 0.98, 1].map((at) => seen(after([command("lensTo", "view", args)], at, { view: props }).view));
            const whole = Math.abs(wide.at(-1)! - wide[0]!);
            expect(whole, name).toBeGreaterThan(8);
            // From where it was, to where it goes, with no step at either end.
            expect(Math.abs(wide[1]! - wide[0]!) / whole, name).toBeLessThan(0.1);
            expect(Math.abs(wide[6]! - wide[5]!) / whole, name).toBeLessThan(0.1);
            for (let i = 1; i < wide.length; i++) expect(Math.sign(wide[i]! - wide[i - 1]!), name).toBe(Math.sign(wide.at(-1)! - wide[0]!));
        }
    });

    it("takes the camera to a whole new view in one move", () => {
        const { view } = after([command("orbitTo", "view", { orbit: 135, distance: 6, target: [0, 2, 4], frustumHeight: 4 })], 0.5);
        expect([view.orbit, view.distance, view.frustumHeight]).toEqual([85, 7, 7]);
        expect(view.target).toEqual({ x: 0, y: 1, z: 2 });
    });

    it("turns the viewport's camera toward another point", () => {
        const { view } = after([command("lookTo", "view", { target: [0, 2, 4] })], 0.5);
        expect(view.target).toEqual({ x: 0, y: 1, z: 2 });
    });
});

describe("a focus on a node", () => {
    const COUNT = 20;
    /** What is sharp, over a clip in which the box moves from 6 metres off through the camera, and is there from `span`. */
    const distances = (span: object, commands: CommandSpec[] = [], view: object = {}) => {
        const doc: CompositionDocument = {
            kind: "composition",
            nodes: [
                { id: "view", type: "canvas3d", parentId: null, layerOrder: 0, props: { width: 400, height: 300, orbit: 90, elevation: 0, distance: 6, fStop: 2, focus: "box", ...view } },
                { id: "other", type: "box3d", parentId: "view", layerOrder: 0, props: { x: 3 } },
                { id: "box", type: "box3d", parentId: "view", layerOrder: 1, props: {}, ...span },
            ],
            commands,
        };
        const instance = new ClipInstance(doc, 1, runtimeScope());
        instance.build();
        return Array.from({ length: COUNT + 1 }, (_, i) => {
            instance.evaluateAt(i / COUNT);
            return (drawn(instance.canvas.children[0] as Canvas3D)!.cameraDescriptor() as PerspectiveCameraData3D).focus as number;
        });
    };
    const passing = { ...command("to", "box", { z: 9 }), easing: { kind: "linear" } } as CommandSpec;

    it("stops at the nearest a lens focuses as the node passes the camera, and never jumps", () => {
        const seen = distances({}, [passing]);
        expect(seen[0]).toBeCloseTo(6);
        for (let i = 1; i < seen.length; i++) expect(seen[i - 1]! - seen[i]!).toBeGreaterThanOrEqual(0);
        expect(Math.max(...seen.slice(1).map((d, i) => seen[i]! - d))).toBeLessThan(0.5);
        expect(seen.at(-1)).toBeCloseTo(0.3);
    });

    it("stays where the node was when it left, and is where it will come before", () => {
        const left = distances({ endAt: 0.5 }, [passing]);
        expect(left[9]! - left[10]!).toBeLessThan(0.5);
        expect(left.slice(10)).toEqual(Array(COUNT - 9).fill(left[10]));
        expect(left[10]).toBeGreaterThan(1.4);
        const early = distances({ startAt: 0.5, props: { z: 2 } });
        expect(early).toEqual(early.map(() => expect.closeTo(4)));
    });

    it("on nothing is what the camera looks at", () => {
        expect(distances({}, [], { focus: "nobody" })[0]).toBeUndefined();
    });
});

describe("a scene at rest", () => {
    const heights = (view: Canvas3D) => drawn(view)?.atRest()?.ops().flatMap((op) => (op.kind === "push" && op.transform?.position ? [(op.transform.position as { y: number }).y] : [])) ?? null;

    it("is as its document writes it, at any time of the clip", () => {
        for (const at of [0, 0.5, 1]) expect(heights(after([command("moveTo", "box", { y: 4 })], at, { box: { y: 1 } }).view)).toEqual([1]);
    });

    it("is not asked for where nothing moves", () => {
        expect(heights(after([], 0.5).view)).toBeNull();
    });
});

describe("a 3D parent's own coordinates", () => {
    const doubled: ChildSpace3D = { toLocal: (x, y, z) => ({ x: x * 2, y: z, z: -y }) };
    const Doubled = component3d({ key: "doubled3d", space: () => doubled });

    function positions(root: Node3D): unknown[] {
        const scene = new Scene3D();
        root.render(scene);
        return scene.ops().flatMap((op) => (op.kind === "push" ? [op.transform?.position] : []));
    }

    it("place a child by its position, and only its position", () => {
        const child = new Box3D({ x: 1, y: 2, z: 3, scaleX: 5 });
        const [, placed] = positions(new Doubled({ children: [child] }) as Node3D);
        expect(placed).toEqual({ x: 2, y: 3, z: -2 });
        expect(child.x).toBe(1);
        expect(child.scaleX).toBe(5);
    });

    it("are the node's local space unless it says otherwise", () => {
        const [, placed] = positions(new Group3D({ children: [new Box3D({ x: 1, y: 2, z: 3 })] }));
        expect(placed).toEqual({ x: 1, y: 2, z: 3 });
    });

    it("can be a viewport's, for the 3D nodes directly inside it", () => {
        const Graph = component2d({ key: "doubledGraph", allowedChildren: ["3d"], space: () => doubled });
        const child = new Box3D({ x: 1, y: 2, z: 3 });
        new Graph({ children: [child] as never }) as Node2D;
        const scene = new Scene3D();
        child.render(scene);
        const [placed] = scene.ops().flatMap((op) => (op.kind === "push" ? [op.transform?.position] : []));
        expect(placed).toEqual({ x: 2, y: 3, z: -2 });
        expect(positions(new Group3D({ children: [new Box3D({ x: 1, y: 2, z: 3 })] }))[1]).toEqual({ x: 1, y: 2, z: 3 });
    });
});
