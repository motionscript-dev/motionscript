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
 * recipe that holds still, and one per frame for one a tween changes, of which the first frame waits for its own.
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

async function buildsAtFrameZero(seconds: number, tweened: boolean): Promise<{ keys: number; first: number; ahead: number }> {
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
    await manager.loadAt(0);
    const first = built;
    manager.prefetch(0);
    store.dispose();
    return { keys: [...records.keys()].filter((k) => k.startsWith("3d:gltf:recipe:")).length, first, ahead: built - first };
}

describe("a recipe behind the model gate", () => {
    it("builds a still recipe once", async () => {
        expect(await buildsAtFrameZero(3, false)).toEqual({ keys: 1, first: 1, ahead: 0 });
    });

    it("holds the first frame for its own form of a tweened recipe, and builds the rest behind it", async () => {
        const { keys, first, ahead } = await buildsAtFrameZero(3, true);
        expect(keys).toBeGreaterThanOrEqual(30);
        // Its own, and the next frame's.
        expect(first).toBe(2);
        expect(first + ahead).toBe(keys);
    });

    it("opens at most 120 frames ahead", async () => {
        const { keys, first, ahead } = await buildsAtFrameZero(20, true);
        expect(first + ahead).toBe(121);
        expect(keys).toBeGreaterThan(121);
    });
});
