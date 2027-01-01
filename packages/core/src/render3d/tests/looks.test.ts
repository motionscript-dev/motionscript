import { describe, expect, it } from "vitest";

import { ManifestAssetCatalog } from "@/assets/catalog";
import { AssetManager } from "@/assets/manager";
import { Env, Fog, Mat, Post } from "@/render3d/builders";
import { Mask, type Mask3D } from "@/render3d/masks";
import { Gpu } from "@/render3d/gpu";
import { Graphics3D } from "@/render3d/graphics3d";
import { depthNudge3D, looksOf3D } from "@/render3d/looks";
import type { LitMaterial3D, Material3D } from "@/render3d/material";
import { Scene3D } from "@/render3d/scene3d";
import { Solid } from "@/render3d/solid/solid";
import { ClipStore } from "@/runtime/clip-store";
import { comp, node, project, runtimeScope, track } from "@/runtime/document.fixtures";
import { ProjectAssets } from "@/runtime/project-assets";
import { asStorage, FakeAudioSink, FakeStorageAdapter, makeAssetTimelineResult } from "@/runtime/runtime.fixtures";

const lookOf = (material: Material3D) => looksOf3D(new Graphics3D().mesh(Solid.box({}), { material }));
const lit = (m: LitMaterial3D) => JSON.stringify(lookOf(m));

describe("what a renderer compiles for a scene", () => {
    it("is one look for every value of a material that has the same parts", () => {
        const at = (t: number) => lit({ fill: [t, 0, 0, 1], roughness: t, metalness: t, emission: "red", emissionStrength: t, coat: { amount: 0.1 + t }, maps: { normal: `n${t}.png`, size: 1 + t } });
        expect(at(0.5)).toBe(at(0));
        expect(at(1)).toBe(at(0.7));
    });

    it("tells what is smooth enough to mirror, which `ssr` draws in its own way", () => {
        for (const more of [{}, { coat: {} }, { opacity: 0.5 }] as LitMaterial3D[]) {
            expect(lit({ ...more, roughness: 0.69 })).toBe(lit({ ...more, roughness: 0.1 }));
            expect(lit({ ...more, roughness: 0.7 })).toBe(lit(more));
            expect(lit({ ...more, roughness: 0.1 })).not.toBe(lit(more));
        }
        const parts = (roughness?: number) => looksOf3D(new Graphics3D().model({ src: "a.glb", parts: { lid: { fill: "red", roughness } } }));
        expect(parts(0.9)).toEqual([{ kind: "model", src: "a.glb", parts: { lid: { roughness: 1 } } }]);
        expect(parts()).toEqual([{ kind: "model", src: "a.glb", parts: { lid: {} } }]);
        const whole = looksOf3D(new Graphics3D().model({ src: "a.glb", parts: { lid: { alphaTest: 0 } } }));
        expect(whole).toEqual([{ kind: "model", src: "a.glb", parts: { lid: { alphaTest: 0 } } }]);
    });

    it("tells what has colors of its own, beside the same thing without", () => {
        const geometry = { type: "buffer" as const, position: [0, 0, 0, 1, 0, 0, 0, 1, 0] }, painted = { ...geometry, color: [1, 0, 0, 0, 1, 0, 0, 0, 1] };
        const g3 = new Graphics3D().mesh(geometry).mesh(painted).mesh(painted).instances(geometry, { instances: [{}] }).instances(geometry, { instances: [{}], colors: ["red"] });
        expect(looksOf3D(g3)).toEqual([{ kind: "mesh", material: {} }, { kind: "mesh", material: {}, colored: true }]);
    });

    it("tells a picture that a model file lays by its second coordinates", () => {
        const of = (more: object) => lit({ maps: { occlusion: { src: "a.png", ...more } } });
        expect(of({ second: true })).not.toBe(of({}));
        expect(of({ flipY: false })).toBe(of({}));
    });

    it("has the picture of a film and of a brushing, and how they are laid", () => {
        expect(lookOf({ film: { map: "f.png" }, maps: { size: 0.3 } })).toEqual([{ kind: "mesh", material: { film: { map: "picture" }, maps: { projection: "uv", size: 1 } } }]);
        expect(lookOf({ brushed: { map: "b.png" } })).toEqual([{ kind: "mesh", material: { brushed: { map: "picture" }, maps: { projection: "uv" } } }]);
        expect(lookOf({ film: { amount: 0, map: "f.png" }, maps: { size: 0.3 } })).toEqual([{ kind: "mesh", material: {} }]);
    });

    it("is another where a group, a picture, a blend or a side first appears", () => {
        const base: LitMaterial3D = { fill: "red" };
        const all: LitMaterial3D[] = [
            base, { ...base, coat: {} }, { ...base, subsurface: {} }, { ...base, maps: { normal: "n.png" } }, { ...base, maps: { normal: "n.png", size: 1 } }, { ...base, opacity: 0.5 },
            { ...base, alphaTest: 0.5 }, { ...base, faces: "both" }, { ...base, glass: {} }, { ...base, lighting: { type: "toon" } }, { ...base, blend: "additive" }, { ...base, toneMapped: false }, { ...base, maps: { height: "h.png" }, relief: { height: 0.1 } },
        ];
        expect(new Set(all.map(lit)).size).toBe(all.length);
        expect(lit({ ...base, coat: { amount: 0 } })).toBe(lit(base));
        expect(lit({ ...base, alphaTest: 0 })).toBe(lit(base));
        expect(lit({ ...base, alphaTest: 0.2 })).toBe(lit({ ...base, alphaTest: 0.9 }));
        expect(lit({ ...base, subsurface: { amount: 0 } })).toBe(lit(base));
        // The renderer draws none.
        expect(lit({ ...base, sheen: { color: "black" } })).toBe(lit(base));
        expect(lit({ fill: "#ff000080" })).toBe(lit({ ...base, opacity: 0.5 }));
    });

    it("tells layers on edges, creases and top from the rest, and pictures that hide their repeat", () => {
        const on = (...where: string[]) => lit({ layers: where.map((w) => ({ ...(w !== "all" && { mask: { type: w } }), material: { metalness: 1 } })) } as LitMaterial3D);
        expect(on("edges")).toBe(on("creases", "all", "top"));
        expect(new Set([on("all"), on("top"), on("edges")]).size).toBe(3);
        expect(on("rim", "bottom")).toBe(on("all"));
        const layers = (...of: LitMaterial3D[]) => lit({ layers: of.map((material) => ({ material })) } as LitMaterial3D);
        expect(layers({ fill: "red" }, { roughness: 0.2 })).toBe(layers({ fill: "blue", metalness: 1 }));
        expect(new Set([layers({ fill: "red" }), layers({ coat: {} }), layers({ glass: {} }), layers({ maps: { color: "a.png" } })]).size).toBe(4);
        expect(lit({ strength: 0.5, layers: [{ material: { fill: "red" } }] })).not.toBe(layers({ fill: "red" }));
        expect(new Set([{}, { ior: 1 }, { emission: "red" }].map((more) => lit({ ...more, layers: [{ material: { fill: "red" } }] }))).size).toBe(3);
        const under = (mask: unknown, more: object = {}) => lit({ layers: [{ mask, material: { metalness: 1 }, ...more }] } as LitMaterial3D);
        expect(new Set([under(null), under([Mask.rim(), Mask.facing()]), under([Mask.top(), Mask.edges(), Mask.rim()]), under(Mask.top())]).size).toBe(4);
        expect(under([Mask.rim(), Mask.facing(), Mask.bottom()])).toBe(under(Mask.noise(), { height: 0.01 }));
        const wall = (maps: object) => lit({ maps: { color: "a.png", size: 1, ...maps } });
        expect(wall({ breakup: true })).toBe(wall({ breakup: true, breakupGrid: [5, 7] }));
        expect(wall({ breakup: true })).not.toBe(wall({}));
    });

    it("has each script of its layers' masks once, whatever it is given", () => {
        const spot = (a: number, more = "") => Mask.shader(`fn mask${more}`, { uniforms: { a } });
        const under = (...masks: Mask3D[]) => lit({ layers: masks.map((mask) => ({ mask, material: { metalness: 1 } })) });
        expect(under(spot(1))).toBe(under(spot(2), spot(3), Mask.rim()));
        expect(new Set([under(spot(1)), under(spot(1), spot(1, "2")), under(Mask.top(), spot(1)), under(Mask.rim())]).size).toBe(4);
        expect(under(spot(1))).toContain("fn mask");
        expect(under(spot(1))).not.toContain("uniforms");
    });

    it("is the same for basics alone and for basics beside a group that is off", () => {
        for (const basics of [{}, { fill: "red" }, { fill: "#ff000080" }, { fill: [1, 0, 0, 0.5] }, { fill: "red", opacity: 0.2, metalness: 1 }, { opacity: 2 }, { fill: "wood.png" }, { fill: "not a colour" }, { fill: { src: "wood.png" } }, { emission: "red", emissionStrength: 3 }] as LitMaterial3D[]) {
            expect(lit(basics), JSON.stringify(basics)).toBe(lit({ ...basics, coat: { amount: 0 } }));
        }
    });

    it("covers a mesh's parts, and leaves out what is hidden", () => {
        const g3 = new Graphics3D().box({ fill: "red", parts: { top: { glass: {} }, left: { fill: "blue" } } });
        expect(looksOf3D(g3).map((l) => l.kind === "mesh" && l.material)).toEqual([{}, { glass: {} }]);
        expect(lookOf({ visible: false })).toEqual([]);
    });

    it("has a surface written in WGSL by its source and what that reads, without a value", () => {
        const WGSL = "struct Params { t: f32 } fn surface(in: SurfaceIn) -> Surface { return surface_default(in); }";
        const at = (t: number, more: object = {}) => {
            const drops = Gpu.program({ buffers: { drops: Gpu.buffer({ type: "f32", count: 4 + t }) }, passes: [Gpu.kernel("@compute @workgroup_size(4) fn fill(@builtin(global_invocation_id) id: vec3u) { drops[id.x] = u.t; }", { over: "drops", uniforms: { t } })] });
            return lookOf(Mat.shader(WGSL, { uniforms: { t }, textures: { foam: `f${t}.png` }, buffers: { drops: drops.buffers.drops }, ...more }));
        };
        expect(at(0)).toMatchObject([{ kind: "mesh", material: { type: "surface", source: WGSL, textures: { foam: "picture" } } }]);
        expect(JSON.stringify(at(0))).not.toContain("uniforms\":{\"t");
        // The same object, so that a clip's many meshes are told apart at no cost.
        expect(at(1)[0]).toEqual(at(0)[0]);
        expect((at(1)[0] as { material: unknown }).material).toBe((at(0)[0] as { material: unknown }).material);
        expect(at(0, { faces: "both" })).not.toEqual(at(0));
        expect(at(0, { textures: {} })).not.toEqual(at(0));
    });

    it("says what a scene does with all of it", () => {
        const scene = new Scene3D().fog(Fog.distance({ color: "red", near: 1, far: 9 })).post([Post.ssr(), Post.bloom()]).environment({ ...Env.studio(), background: true }).shadows();
        expect(looksOf3D(scene)).toEqual([{ kind: "frame", fog: true, reflections: true, background: true, bloom: true, shadows: true }]);
        expect(looksOf3D(new Scene3D().perspective({ fStop: 2 }))).toEqual([{ kind: "frame", lensBlur: true }]);
        expect(looksOf3D(new Scene3D().shadows().ground(true))).toEqual([{ kind: "frame", shadows: true }, { kind: "mesh", material: { type: "shadow", depthWrite: false } }]);
        expect(looksOf3D(new Scene3D())).toEqual([]);
        const lights = (...types: ("softBox" | "lamp")[]) => looksOf3D(types.reduce((s, type) => s.light({ type }), new Scene3D()));
        expect(lights("lamp", "softBox")).toEqual([{ kind: "frame", softBoxes: true, manyLights: false }]);
        expect(lights("lamp")).toEqual([{ kind: "frame", softBoxes: false, manyLights: false }]);
        expect(lights(...Array<"lamp">(17).fill("lamp"))).toMatchObject([{ manyLights: true }]);
    });

    it("keeps `polygonOffset` to a few steps, whole numbers up to 8 among them", () => {
        for (const v of [0, 1, -1, 2, 3, 4, 5, 6, 7, 8, 0.25, -0.5]) expect(depthNudge3D(v)).toBe(v);
        const steps = new Set(Array.from({ length: 1000 }, (_, i) => depthNudge3D(i / 100)));
        expect(steps.size).toBeLessThan(40);
        for (let v = 0.0625; v < 500; v *= 1.01) expect(Math.abs(depthNudge3D(v) - v) / v).toBeLessThanOrEqual(0.125);
    });
});

/** What the frame at `frame` asks for, and what is asked for behind it, in a clip where a box gets a coat and fades from its third second. */
async function preparedAt(frame: number): Promise<{ first: unknown[]; ahead: unknown[] }> {
    const catalog = new ManifestAssetCatalog({ image: {}, video: {}, audio: {}, font: {} });
    const doc = project([track("a", comp(
        [node("view", "canvas3d", { width: 100, height: 50 }), node("box", "box3d", { fill: "red" }, "view")],
        [3, [
            { target: "box", type: "materialTo", args: { coat: { amount: 1 } }, duration: 2 },
            { target: "box", type: "to", args: { opacity: 0 }, duration: 2 },
        ]],
        8,
    ))]);
    const store = new ClipStore(doc, runtimeScope({ assets: catalog }));
    store.discover("a");
    const assets = new ProjectAssets(10, catalog).update([{ id: "a", startFrame: 0, records: store.trackAssets("a")!.assetRecords }]);
    const storage = new FakeStorageAdapter();
    const manager = new AssetManager(makeAssetTimelineResult({ assets, tracks: [] }), asStorage(storage), new FakeAudioSink());
    await manager.loadAt(frame);
    const first = storage.prepare3DCalls.slice();
    manager.prefetch(frame);
    store.dispose();
    return { first, ahead: storage.prepare3DCalls.slice(first.length) };
}

describe("a clip's looks", () => {
    it("are asked for ahead of the frame that shows them, once each through a tween", async () => {
        // The stage's own: its indirect light, its shadows, and the ground both fall on.
        const stage = [{ kind: "frame", indirect: true, bounce: true, shadows: true }, { kind: "mesh", material: { type: "shadow", depthWrite: false } }];
        expect(await preparedAt(0)).toEqual({
            first: [...stage, { kind: "mesh", material: {} }],
            ahead: [{ kind: "mesh", material: { opacity: 0.5, coat: {} } }],
        });
    });
});
