import { describe, expect, it } from "vitest";
import { Canvas3D } from "@/components/builtins/three/canvas3d";
import { Box3D, Group3D } from "@/components/builtins/three/three";
import { Text } from "@/components/builtins/text/text";
import { Canvas2D } from "@/components/trees/root/canvas2d-node";
import { FakeMeasureContext } from "@/runtime/runtime.fixtures";
import type { BoxBounds } from "@/layout/bounds";
import { nodeBoxAt, pickSceneView, projectNode3DAt, projectScene3DAt } from "@/runtime/node-picking";
import type { Viewport3D } from "@/runtime/node-picking3d";
import { sceneViewCamera, sceneViewGrid, solidFillOf, type SceneView } from "@/runtime/scene-view";

const CAMERA = { orbit: 35, elevation: 20, distance: 12, target: [0, 1, 0] as [number, number, number] };

function stage(props: Record<string, unknown> = {}) {
    const canvas = new Canvas3D({
        id: "view", width: 400, height: 300, ...CAMERA, ...props,
        children: [new Group3D({ x: 2, y: 1, children: [new Box3D({ width: 1 })] } as any), new Text({ text: "HUD" } as any)],
    } as any);
    const root = new Canvas2D({ width: 1920, height: 1080, children: [canvas] } as any);
    root.layout({ x: 0, y: 0, width: 1920, height: 1080 } as BoxBounds, new FakeMeasureContext());
    return { root, canvas: canvas as unknown as Viewport3D };
}

const look = (over: Partial<SceneView> = {}): SceneView => ({
    nodeId: "view", ...CAMERA, rect: { x: 0, y: 0, width: 400, height: 300 }, inset: null, background: "#101010", ...over,
});
const POINT = [{ x: 1, y: 2, z: -1 }];

describe("a scene view", () => {
    it("sees what the scene's own camera sees when it stands where that does", () => {
        const { root, canvas } = stage();
        const box = nodeBoxAt(root, "0.0.0")!;
        const point = projectScene3DAt(root, "0", POINT)![0]!;
        const center = nodeBoxAt(root, "0")!.center;
        canvas._sceneView = look({ rect: { ...center, width: 400, height: 300 } });
        const seen = nodeBoxAt(root, "0.0.0")!;
        expect(seen.center.x).toBeCloseTo(box.center.x, 6);
        expect(seen.center.y).toBeCloseTo(box.center.y, 6);
        const again = projectScene3DAt(root, "0", POINT)![0]!;
        expect(again.x).toBeCloseTo(point.x, 6);
        expect(again.y).toBeCloseTo(point.y, 6);
    });

    it("puts the picture on its rect, level, however the viewport is turned", () => {
        const plain = stage();
        const turned = stage({ rotation: 30, scale: 0.5 });
        const rect = { x: 100, y: -50, width: 800, height: 600 };
        plain.canvas._sceneView = look({ rect });
        turned.canvas._sceneView = look({ rect });
        const a = projectNode3DAt(plain.root, "0.0", POINT, [])!.parentPoints[0]!;
        const b = projectNode3DAt(turned.root, "0.0", POINT, [])!.parentPoints[0]!;
        expect(b.x).toBeCloseTo(a.x, 6);
        expect(b.y).toBeCloseTo(a.y, 6);
        const target = projectScene3DAt(plain.root, "0", [{ x: 0, y: 1, z: 0 }])![0]!;
        expect(target.x).toBeCloseTo(100, 6);
        expect(target.y).toBeCloseTo(-50, 6);
    });

    it("picks a node past the viewport's own box, and nothing where the view shows none", () => {
        const { root, canvas } = stage();
        canvas._sceneView = look({ target: [12, 1, 0], orbit: 90, elevation: 0 });
        const at = nodeBoxAt(root, "0.0")!.center;
        expect(Math.abs(at.x)).toBeGreaterThan(200);
        expect(pickSceneView(canvas, "0", at)?.path).toBe("0.0");
        expect(pickSceneView(canvas, "0", { x: 0, y: 140 })).toBeNull();
    });

    it("widens the lens for the scene round the rect without moving anything in it", () => {
        const wide = sceneViewCamera(look(), { type: "perspective", fov: 90, near: 1, far: 5 }, 2);
        expect(wide).toMatchObject({ type: "perspective", distance: 12, orbit: 55 });
        expect(Math.tan(((wide as { fov: number }).fov * Math.PI) / 360)).toBeCloseTo(2, 9);
        expect(wide.near).toBeUndefined();
        expect(sceneViewCamera(look(), { type: "orthographic", frustumHeight: 8 }, 2)).toMatchObject({ frustumHeight: 16 });
    });

    it("leaves the scene's camera, fog and post behind", () => {
        const { canvas } = stage({ fog: { type: "distance", color: "#ffffff", near: 8, far: 30 }, shadows: true, post: [{ type: "bloom" }] });
        const scene = canvas._scene3D()!;
        expect(scene.fogDescriptor()).not.toBeNull();
        const seen = scene._seenBy({ type: "perspective", distance: 3 });
        expect(seen.fogDescriptor()).toBeNull();
        expect(seen.postEffects()).toHaveLength(0);
        expect(seen.shadowSettings()).toEqual(scene.shadowSettings());
        expect(seen.ops().filter((op) => op.kind === "camera")).toHaveLength(1);
        expect(seen.cameraDescriptor()).toEqual({ type: "perspective", distance: 3 });
        expect(scene.cameraDescriptor()).not.toEqual(seen.cameraDescriptor());
    });

    it("draws a floor whose cells suit the distance, and reuses it", () => {
        const width = (distance: number) => {
            const op = sceneViewGrid(look({ distance }), "#000000").ops()[0] as any;
            return Math.max(...op.geometry.position);
        };
        expect(width(12)).toBe(60);
        expect(width(1200)).toBe(6000);
        const geometry = () => (sceneViewGrid(look(), "#000000").ops()[0] as any).geometry;
        expect(geometry()).toBe(geometry());
    });

    it("takes its background from the first solid fill that shows", () => {
        expect(solidFillOf([{ type: "linear-gradient" }, { type: "solid", color: [1, 0, 0, 1] }])).toEqual([1, 0, 0, 1]);
        expect(solidFillOf([{ type: "solid", color: [1, 0, 0, 0] }])).toBeNull();
        expect(solidFillOf(undefined)).toBeNull();
    });
});
