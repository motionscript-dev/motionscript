import { describe, expect, it } from "vitest";
import { Graphics3D } from "@/render3d/graphics3d";
import { applyMatrix4, invert4, transformMatrix4 } from "@/render3d/matrix4";
import { corners3 } from "@/render3d/bounds3d";
import { resolveCameraPlacement, type PerspectiveCameraData3D } from "@/render3d/camera";
import { Scene3D } from "@/render3d/scene3d";
import { backdropParts3D, partsBounds3D, partsOutline3D, partGeometry3D, reviewCameras3D, sceneParts3D } from "@/review3d/scene-parts";
import { Env, Mat } from "@/render3d/builders";
import { environmentData3D } from "@/render3d/environment";
import { reviewScene3D } from "@/review3d/review-scene";
import { resolveVector3 } from "@/render3d/vector3";

/** A ground, a table on it, and on the table a tower and a turned box, each in a node of its own. */
function scene(): Scene3D {
    const s = new Scene3D();
    s.perspective({ position: [0, 5, 20], fov: 40 });
    s.light({ type: "ambient", intensity: 1 });
    s.fog({ type: "distance", color: "#ffffff", near: 1, far: 50 });
    s.environment({ ...Env.studio(), background: true });
    s.begin({ id: "set" });
    s.draw(new Graphics3D().box({ width: 40, height: 0.1, depth: 40, position: [0, -0.05, 0] }));
    s.draw(new Graphics3D().box({ width: 10, height: 0.2, depth: 6, position: [0, 0.1, 0] }));
    s.end();
    s.begin({ id: "model", transform: { position: { x: 1, y: 0.2, z: 0 } } });
    s.begin({ id: "tower" });
    s.draw(new Graphics3D().box({ width: 1, height: 4, depth: 1, position: [0, 2, 0], material: { type: "lit", fill: "#ff0000", faces: "both", alphaTest: 0.5 } }));
    s.end();
    s.begin({ id: "ghost", transform: { visible: false } });
    s.draw(new Graphics3D().sphere({ radius: 50 }));
    s.end();
    s.begin({ id: "chair", transform: { position: { x: -3, y: 0, z: 1 } } });
    s.draw(new Graphics3D().box({ width: 1, height: 1, depth: 1, position: [0, 0.5, 0] }));
    s.end();
    s.end();
    return s;
}

describe("sceneParts3D", () => {
    it("measures what shows, in world space, under the nodes it is in", () => {
        const parts = sceneParts3D(scene());
        expect(parts.map((p) => p.nodes)).toEqual([["set"], ["set"], ["model", "tower"], ["model", "chair"]]);
        const { min, max } = parts[2].bounds!;
        expect([min.x, min.y, min.z, max.x, max.y, max.z].map((v) => Number(v.toFixed(6)))).toEqual([0.5, 0.2, -0.5, 1.5, 4.2, 0.5]);
    });

    it("takes a ground and the table on it for the set, and never the model", () => {
        const parts = sceneParts3D(scene());
        expect(backdropParts3D(parts)).toEqual([parts[0], parts[1]]);
        expect(backdropParts3D([parts[0]])).toEqual([]);
        expect(backdropParts3D(parts.slice(2))).toEqual([]);
    });

    it("measures a model by what the host knows of it", () => {
        const s = new Scene3D();
        s.begin({ id: "m", transform: { position: { x: 5, y: 0, z: 0 } } });
        s.draw(new Graphics3D().model({ src: "a.glb" }));
        s.end();
        expect(sceneParts3D(s)[0].bounds).toBeNull();
        const bounds = { min: { x: -1, y: 0, z: -1 }, max: { x: 1, y: 2, z: 1 } };
        expect(sceneParts3D(s, { models: () => ({ bounds, materials: {} }) })[0].bounds).toEqual({ min: { x: 4, y: 0, z: -1 }, max: { x: 6, y: 2, z: 1 } });
    });
});

describe("reviewCameras3D", () => {
    it.each([1, 1.6, 0.7])("fits everything into every picture at aspect %s", (aspect) => {
        const parts = sceneParts3D(scene()).slice(2);
        const box = partsBounds3D(parts)!;
        const outline = partsOutline3D(parts);
        for (const [name, camera] of Object.entries(reviewCameras3D(box, aspect, box, outline))) {
            const { orbit = 0, elevation = 0 } = camera as { orbit?: number; elevation?: number };
            const { position } = resolveCameraPlacement(camera);
            const view = invert4(transformMatrix4({ position, rotation: { x: -elevation, y: orbit, z: 0, order: "YXZ" } }, null))!;
            const flat = camera.type === "orthographic";
            const half = flat ? 1 : Math.tan(((camera as PerspectiveCameraData3D).fov! * Math.PI) / 360);
            const height = (camera as { frustumHeight?: number }).frustumHeight;
            const seen = (flat ? corners3(box) : outline).map((p) => applyMatrix4(view, p));
            const reach = Math.max(...seen.map((p) => Math.max(Math.abs(p.x) / aspect, Math.abs(p.y)) / (flat ? height! / 2 : -p.z * half)));
            expect(reach, name).toBeLessThanOrEqual(1);
            if (name === "three-quarter") expect(reach).toBeGreaterThan(0.85);
            expect(Math.max(...seen.map((p) => p.z)), name).toBeLessThan(0);
        }
    });

    it("stands the right camera at +x and the top one above, the bottom one below", () => {
        const cameras = reviewCameras3D({ min: { x: -1, y: -1, z: -1 }, max: { x: 1, y: 1, z: 1 } }, 1);
        const at = (name: keyof typeof cameras) => resolveCameraPlacement(cameras[name]).position;
        expect(at("right").x).toBeGreaterThan(1);
        expect(at("front").z).toBeGreaterThan(1);
        expect(at("top").y).toBeGreaterThan(1);
        expect(at("bottom").y).toBeLessThan(-1);
        expect(resolveVector3(cameras.top.target)).toEqual({ x: 0, y: 0, z: 0 });
    });
});

describe("reviewScene3D", () => {
    it("shows a line in metres as the surface it is, and one in pixels as a line", () => {
        const s = new Scene3D();
        const points = [[0, 0, 0], [1, 0, 0]] as [number, number, number][];
        s.draw(new Graphics3D().line({ points, stroke: { weight: 0.1, weightUnit: "m", fill: "red" } }).line({ points, stroke: { weight: 4, fill: { type: "linear-gradient", colors: ["red", "blue"] } as never } }));
        const lines = (look: "clay" | "normals") => reviewScene3D(s, { look }).ops().filter((op) => op.kind === "line").map((op) => op.material.type);
        expect(lines("clay")).toEqual(["lit", "lineBasic"]);
        expect(lines("normals")).toEqual(["normal"]);
    });

    const drawn = (s: Scene3D) => s.ops().filter((op) => op.kind === "mesh") as unknown as { material: Record<string, unknown> }[];

    it("draws clay without the scene's colours, light, fog or sky, but with its cut-outs", () => {
        const clay = reviewScene3D(scene(), { look: "clay" });
        clay.assertBalanced();
        expect(drawn(clay)).toHaveLength(4);
        expect(drawn(clay)[2].material).toMatchObject({ type: "lit", metalness: 0, faces: "both", alphaTest: 0.5 });
        expect(drawn(clay)[2].material.fill).toBe(drawn(clay)[0].material.fill);
        expect(clay.fogDescriptor()).toBeNull();
        expect(clay.environmentDescriptor()).toBeNull();
        expect(clay.ops().some((op) => op.kind === "light" && op.light.type === "ambient")).toBe(false);
        expect(clay.cameraDescriptor()).toEqual(scene().cameraDescriptor());
    });

    it("draws each surface twice for a wireframe with its hidden lines hidden", () => {
        const meshes = drawn(reviewScene3D(scene(), { look: "wireframe" }));
        expect(meshes).toHaveLength(8);
        expect(meshes.map((m) => Boolean(m.material.wireframe))).toEqual([false, true, false, true, false, true, false, true]);
    });

    it("gives every part a colour of its own, none of them black", () => {
        const colours = drawn(reviewScene3D(scene(), { look: "parts" })).map((m) => m.material.fill);
        expect(new Set(colours).size).toBe(4);
        expect(colours).not.toContain("#000000");
    });

    it("tells the named parts of one mesh apart, which outlines a window flush with its wall", () => {
        const s = new Scene3D();
        const box = (parts?: Record<string, object>) => s.draw(new Graphics3D().box({ width: 1, height: 1, depth: 1, parts }));
        s.begin({ id: "house" });
        box({ wall: { fill: "#ffffff" }, glass: { fill: "#ffffff" } });
        box();
        s.end();
        const [first, second] = drawn(reviewScene3D(s, { look: "parts" })) as unknown as { material: { fill: string }; parts: Record<string, { fill: string }> }[];
        expect(new Set([first.material.fill, first.parts.wall.fill, first.parts.glass.fill, second.material.fill]).size).toBe(4);
    });

    it("asks nothing of a look that only its source's pictures can answer", () => {
        const s = new Scene3D();
        s.begin({ id: "wall" });
        s.draw(new Graphics3D().box({ width: 1, height: 1, depth: 1, material: { type: "lit", maps: { normal: "n.webp", height: "h.webp" }, relief: { normal: 0.5, height: 0.01 } } }));
        s.end();
        const [{ material }] = drawn(reviewScene3D(s, { look: "clay" }));
        expect(material).toMatchObject({ relief: { height: 0.01 }, maps: { height: "h.webp" } });
        expect(material.relief).not.toHaveProperty("normal");
    });

    it("repaints a model by every name the host gives, each keeping its own shape", () => {
        const s = new Scene3D();
        s.begin({ id: "m" });
        s.draw(new Graphics3D().model({ src: "a.glb" }));
        s.end();
        const clay = reviewScene3D(s, { look: "clay", models: () => ({ bounds: null, materials: { leaf: { fill: "#00ff00", flat: true, coat: {}, faces: "both" } } }) });
        const { parts } = clay.ops().find((op) => op.kind === "model") as unknown as { parts: Record<string, Record<string, unknown>> };
        expect(parts.leaf).toMatchObject({ type: "lit", flat: true, faces: "both" });
        expect(parts.leaf).not.toHaveProperty("coat");
        expect(parts.leaf.fill).not.toBe("#00ff00");
    });

    it("keeps to some nodes, or leaves parts out", () => {
        expect(drawn(reviewScene3D(scene(), { look: "clay", nodes: ["model"] }))).toHaveLength(2);
        const [ground] = sceneParts3D(scene());
        expect(drawn(reviewScene3D(scene(), { look: "clay", omit: new Set([ground.op]) }))).toHaveLength(3);
    });

    it("draws a mesh in other materials where asked, in the real look", () => {
        const source = scene(), { op } = sceneParts3D(source)[2], material = Mat.lit({ fill: "#00ff00" });
        const drawn = reviewScene3D(source, { look: "real", materials: new Map([[op, { material }]]) }).ops().flatMap((one) => ("material" in one ? [one.material] : []));
        expect(drawn.filter((one) => one === material)).toHaveLength(1);
        expect(drawn.some((one) => (one as { fill?: unknown }).fill === "#ff0000")).toBe(false);
    });

    it("says where a model file's mesh stands and what its parts are in", () => {
        const source = new Scene3D(), parts = { body: { fill: "#ff0000" } };
        source.draw(new Graphics3D().model({ src: "a.glb", position: [1, 2, 3], parts }));
        const [{ op }] = sceneParts3D(source), made = partGeometry3D(source, op)!;
        expect(made).toMatchObject({ model: "a.glb", mesh: null, parts });
        expect(applyMatrix4(made.worlds[0], { x: 0, y: 0, z: 0 })).toMatchObject({ x: 1, y: 2, z: 3 });
    });

    it("changes nothing of the real look but the shot when plain", () => {
        const same = reviewScene3D(scene(), { look: "real" });
        expect(drawn(same).map((m) => m.material)).toEqual(drawn(scene()).map((m) => m.material));
        expect(same.fogDescriptor()).toEqual(scene().fogDescriptor());
        const plain = reviewScene3D(scene(), { look: "real", plain: true });
        expect(plain.fogDescriptor()).toBeNull();
        expect(plain.environmentDescriptor()).toMatchObject({ ...environmentData3D(Env.studio()), background: false });
    });
});
