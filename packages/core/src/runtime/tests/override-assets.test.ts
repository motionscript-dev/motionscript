import { describe, expect, it } from "vitest";

import { node, openController, project, still, track } from "@/runtime/document.fixtures";

/** What an override names is on no track's asset timeline: the controller loads it, and paints once it is in. */

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const MAPS = { color: "color.png", normal: "normal.png", orm: "orm.png" };

async function openMesh() {
    const opened = openController(project([track("a", still(
        node("view", "canvas3d", { width: 100, height: 100 }),
        node("ball", "sphere3d", { radius: 1 }, "view"),
    ), { duration: 1 })]));
    await opened.controller.seek(0);
    await flush();
    const path = opened.controller.getTreeState()!.children[0].children.find((child) => child.id === "ball")!.path;
    return { ...opened, path };
}

/** Holds every load until released. */
function park(storage: Awaited<ReturnType<typeof openMesh>>["storage"]) {
    const waiting = new Map<string, () => void>();
    const load = storage.loadAsset.bind(storage);
    storage.loadAsset = async (key, record) => {
        await new Promise<void>((resolve) => { waiting.set(key, resolve); });
        return load(key, record);
    };
    return async (...keys: string[]) => {
        for (const key of keys) waiting.get(key)!();
        await flush();
    };
}

describe("what an override names", () => {
    it("is loaded, every picture of it, before the repaint shows any of it", async () => {
        const { controller, storage, rc, path } = await openMesh();
        const release = park(storage);
        const renders = rc.renderCount;

        controller.setNodeOverride(path, { roughness: 0.2, material: { maps: MAPS } });
        controller.repaint();
        await flush();
        expect(rc.renderCount).toBe(renders);

        await release(MAPS.color, MAPS.normal);
        expect(rc.renderCount).toBe(renders);

        await release(MAPS.orm);
        expect(rc.renderCount).toBeGreaterThan(renders);
        expect(Object.values(MAPS).every((src) => storage.isLoaded(src))).toBe(true);
        controller.dispose();
    });

    it("paints at once when it is all loaded, or names nothing", async () => {
        const { controller, rc, path } = await openMesh();
        controller.setNodeOverride(path, { material: { maps: MAPS } });
        controller.repaint();
        await flush();

        let renders = rc.renderCount;
        controller.setNodeOverride(path, { material: { maps: { color: MAPS.color } } });
        controller.repaint();
        expect(rc.renderCount).toBe(renders + 1);

        renders = rc.renderCount;
        controller.setNodeOverride(path, { x: 2 });
        controller.repaint();
        expect(rc.renderCount).toBe(renders + 1);
        controller.dispose();
    });

    it("holds nothing back once another override, or none, has taken its place", async () => {
        const { controller, storage, rc, path } = await openMesh();
        const release = park(storage);
        controller.setNodeOverride(path, { material: { maps: MAPS } });
        controller.repaint();

        const renders = rc.renderCount;
        controller.clearNodeOverrides(path);
        expect(rc.renderCount).toBe(renders + 1);
        await release(...Object.values(MAPS));
        controller.dispose();
    });

    it("paints without what cannot be loaded, and asks for it once", async () => {
        const { controller, storage, rc, path } = await openMesh();
        storage.loadShouldReject = true;
        const renders = rc.renderCount;
        controller.setNodeOverride(path, { material: { maps: MAPS } });
        controller.repaint();
        await flush();
        expect(rc.renderCount).toBeGreaterThan(renders);
        const asked = storage.loadAssetCalls.length;
        controller.repaint();
        await flush();
        expect(storage.loadAssetCalls).toHaveLength(asked);
        controller.dispose();
    });
});
