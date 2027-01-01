import { describe, expect, it } from "vitest";
import type { AssetScope } from "@/assets/scope";
import type { Canvas3D } from "@/components/builtins/three/canvas3d";
import { component3d } from "@/components/factory/component3d";
import { Types } from "@/components/factory/types";
import { Registry } from "@/document/registry";
import { documentDuration, type CommandSpec, type CompositionDocument } from "@/document/types";
import { Graphics3D } from "@/render3d/graphics3d";
import type { BufferGeometry3D } from "@/render3d/geometry";
import type { Meshes3D } from "@/render3d/on3d";
import { nodePlace3D } from "@/render3d/place3d";
import type { Scene3D } from "@/render3d/scene3d";
import { Solid } from "@/render3d/solid/solid";
import { ClipInstance } from "@/runtime/clip-instance";
import { runtimeScope } from "@/runtime/document.fixtures";
import { FakeMeasureContext } from "@/runtime/runtime.fixtures";
import type { Node } from "@/components/trees/node/node";

/** A hill as wide as it is long, 1 high at x = 0 and 0 at x = 4. */
const HILL: BufferGeometry3D = { type: "buffer", position: [-4, 0, -4, -4, 0, 4, 0, 1, 4, -4, 0, -4, 0, 1, 4, 0, 1, -4, 0, 1, -4, 0, 1, 4, 4, 0, 4, 0, 1, -4, 4, 0, 4, 4, 0, -4] };
const CUBE: BufferGeometry3D = { type: "buffer", position: [-0.5, -0.5, 0, 0.5, -0.5, 0, 0, 0.5, 0] };

/** Draws a mark where another node is, and says where that was. */
const told: (readonly number[] | null)[] = [];
const Marker = component3d({
    key: "marker", state: { of: Types.nodeRef() },
    render: (ctx, s) => {
        const at = s.of?.toHere([0, 0, 0]) ?? null;
        told.push(at);
        if (at) ctx.draw(new Graphics3D().mesh(CUBE, { fill: "#fff", position: at }));
    },
});

const Eye = component3d({ key: "eye", state: {}, render: (ctx) => ctx.camera({ type: "perspective", target: [0, 2, -5] }) });

function clip(commands: CommandSpec[], meshes: Meshes3D | undefined, more: object[] = []): { at(t: number): Scene3D; instance: ClipInstance } {
    const doc = {
        kind: "composition", commands,
        nodes: [
            { id: "view", type: "canvas3d", parentId: null, layerOrder: 0, props: { width: 400, height: 300, fStop: 2, focus: "ball" } },
            { id: "ball", type: "mesh3d", parentId: "view", layerOrder: 0, props: { geometry: CUBE, fill: "#fff", position: [-4, 5, 0], on: { node: "land", upright: 1 } } },
            { id: "land", type: "mesh3d", parentId: "view", layerOrder: 1, props: { geometry: HILL, fill: "#fff" } },
            ...more,
        ],
    } as unknown as CompositionDocument;
    const measurer = Object.assign(new FakeMeasureContext(), { meshes3D: meshes });
    const instance = new ClipInstance(doc, documentDuration(doc), runtimeScope({ registry: new Registry({ nodes: { marker: Marker as never, eye: Eye as never } }), measurer }));
    instance.build();
    return { instance, at: (t) => { instance.evaluateAt(t); return (instance.canvas.children[0] as unknown as { _scene3D(): Scene3D })._scene3D(); } };
}
const meshes: Meshes3D = { geometry: (g) => (g.type === "buffer" ? g : null), model: () => null };
const slide: CommandSpec = { id: "c", type: "moveTo", targetId: "ball", at: 0, duration: 1, args: { x: 4 } } as never;
const middle = (scene: Scene3D) => nodePlace3D(scene, "ball")!;

describe("a node of a document that stands on another", () => {
    it("follows the ground as it is moved, the same however it is asked", () => {
        const { at } = clip([slide], meshes), played = [0, 0.25, 0.5, 0.75, 1].map((t) => middle(at(t)));
        // The hill rises a quarter as fast as the ball goes.
        for (const p of played) expect(p.y).toBeCloseTo(1 - Math.abs(p.x) / 4 + 0.5, 6);
        expect(new Set(played.map((p) => p.x)).size).toBe(5);
        expect(middle(clip([slide], meshes).at(0.75))).toEqual(played[3]);
    });

    it("is where the camera focuses and where another node finds it", () => {
        const { at } = clip([slide], meshes, [{ id: "mark", type: "marker", parentId: "view", layerOrder: 2, props: { of: "ball", position: [0, 0, 1] } }]);
        told.length = 0;
        const scene = at(0.5), found = told.at(-1)!;
        expect(found[1]).toBeCloseTo(1.5, 6);
        expect(found[2]).toBeCloseTo(-1, 6);
        // The mark itself is drawn there.
        expect(nodePlace3D(scene, "mark")!.y).toBeCloseTo(1.5, 6);
        const lifted = clip([], undefined).at(0).cameraDescriptor() as { focus?: number }, stood = clip([], meshes).at(0).cameraDescriptor() as { focus?: number };
        expect(stood.focus).not.toBe(lifted.focus);
    });

    it("stays at its position where the host has no triangles, for the renderer to put down", () => {
        const scene = clip([], undefined).at(0);
        expect(middle(scene).y).toBeCloseTo(5, 6);
        expect(scene._settle(meshes).issues).toEqual([]);
        expect(middle(scene).y).toBeCloseTo(0.5, 6);
    });

    it("carries a camera in a group, and says so to a camera with an `on` of its own", () => {
        const own = clip([], meshes, [{ id: "cam", type: "eye", parentId: "view", layerOrder: 3, props: { position: [0, 2, 0], on: { node: "land" } } }]).at(0);
        expect(own.issues.map((i) => i.message)).toEqual([expect.stringContaining("Put it inside a `group3d` that has the `on`")]);
        const held = clip([], meshes, [
            { id: "rig", type: "group3d", parentId: "view", layerOrder: 3, props: { position: [0, 7, 0], on: { node: "land", upright: 1 } } },
            { id: "cam", type: "eye", parentId: "rig", layerOrder: 0, props: { position: [0, 2, 0] } },
        ]).at(0);
        expect(held.issues).toEqual([]);
        expect(nodePlace3D(held, "cam")!.y).toBeCloseTo(1, 6);
        expect(held.ops().find((o) => o.kind === "push" && o.transform?.key === "rig")).toMatchObject({ transform: { quaternion: { x: 0, y: 0, z: 0, w: 1 } } });
    });

    it("has the modeler and what it names loaded", () => {
        const { instance } = clip([], meshes), keys: string[] = [];
        const view = instance.canvas.children[0] as unknown as Canvas3D, ball = (view as unknown as { _allChildren: Node[] })._allChildren.find((n) => n.id === "ball")!;
        const scope = { loader: (key: string) => void keys.push(key), font: () => { } } as unknown as AssetScope;
        ball.set({ on: { geometry: Solid.box() } } as never);
        ball.declareAssets(scope);
        expect(keys).toContain("3d:modeler");
        expect(keys.some((k) => k.startsWith("3d:solid:ball|on"))).toBe(true);
        ball.set({ on: { src: "land.glb" } } as never);
        ball.declareAssets(scope);
        expect(keys.some((k) => k.includes("land.glb"))).toBe(true);
    });
});
