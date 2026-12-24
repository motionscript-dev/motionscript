import { describe, expect, it } from "vitest";

import { ManifestAssetCatalog } from "@/assets/catalog";
import { AssetManager } from "@/assets/manager";
import { component3d } from "@/components/factory/component3d";
import { Types } from "@/components/factory/types";
import { Registry } from "@/document/registry";
import { Graphics3D } from "@/render3d/graphics3d";
import { ClipStore } from "@/runtime/clip-store";
import { comp, node, project, runtimeScope, track } from "@/runtime/document.fixtures";
import { ProjectAssets } from "@/runtime/project-assets";
import { FakeAudioSink, FakeStorageAdapter, asStorage, makeAssetTimelineResult } from "@/runtime/runtime.fixtures";

/**
 * How the gate a GLB waits behind treats a geometry built from a recipe, keyed by the recipe's hash: one build for a
 * recipe that holds still, and one per frame, all of them before the first frame, for one a tween changes.
 */

const Wall = component3d({
    key: "recipeWall",
    state: { width: Types.number(1) },
    commands: { grow: { args: {}, run: (timeline) => timeline.animate((t) => ({ width: 1 + t }), { eased: false }) } },
    render: (ctx, s) => {
        const g = new Graphics3D();
        g.model({ src: `recipe:${s.width}` } as never);
        ctx.draw(g);
    },
});

const catalog = () => new ManifestAssetCatalog({ image: {}, video: {}, audio: {}, font: {} });

async function buildsBeforeFrameZero(seconds: number, tweened: boolean, ahead: "wait" | "start" = "wait"): Promise<{ keys: number; built: number }> {
    const doc = project([track("a", comp(
        [node("view", "canvas3d", { width: 100, height: 50 }), node("wall", "recipeWall", {}, "view")],
        tweened ? [{ target: "wall", type: "grow", args: {}, duration: seconds }] : [],
        seconds,
    ))]);
    const store = new ClipStore(doc, runtimeScope({ registry: new Registry({ nodes: [Wall as never] }), assets: catalog() }));
    store.discover("a");
    const records = store.trackAssets("a")!.assetRecords;
    const assets = new ProjectAssets(10, catalog()).update([{ id: "a", startFrame: 0, records }]);
    const storage = new FakeStorageAdapter();
    let built = 0;
    Object.assign(storage, { loadResource3D: async () => { built++; } });
    const manager = new AssetManager(makeAssetTimelineResult({ assets, tracks: [] }), asStorage(storage), new FakeAudioSink());
    await manager.loadAt(0, { ahead });
    store.dispose();
    return { keys: [...records.keys()].filter((k) => k.includes("recipe:")).length, built };
}

describe("a recipe behind the model gate", () => {
    it("builds a still recipe once", async () => {
        expect(await buildsBeforeFrameZero(3, false)).toEqual({ keys: 1, built: 1 });
    });

    it("builds every frame of a tweened recipe before the first frame draws", async () => {
        const { keys, built } = await buildsBeforeFrameZero(3, true);
        console.log({ keys, built });
        expect(keys).toBeGreaterThanOrEqual(30);
        expect(built).toBe(keys);
    });

    it("opens at most 120 frames ahead", async () => {
        const { keys, built } = await buildsBeforeFrameZero(20, true);
        console.log({ keys, built });
        expect(built).toBe(121);
        expect(keys).toBeGreaterThan(built);
    });
});
