import { describe, expect, it, vi } from "vitest";
import { Mat, type Look3D } from "@motionscript/core";

import type { Renderer } from "../../../pkg/ms_renderer.js";
import { encodeLook3D, Pipelines3D, readLook3D } from "../looks";

const words = (look: Look3D) => [...encodeLook3D(readLook3D(look))];

describe("a look", () => {
    it("is what a frame does, or a drawable's kind and its material", () => {
        expect(words({ kind: "frame", fog: true, reflections: true })).toEqual([5, 0]);
        expect(words({ kind: "frame", shadows: true })).toEqual([16, 0]);
        expect(words({ kind: "sprite", material: Mat.lit({}) }).slice(0, 3)).toEqual([0, 1, 3]);
    });

    it("differs by what compiles differently", () => {
        const of = (material: object) => words({ kind: "mesh", material: Mat.lit(material) }).join();
        expect(of({ coat: {} })).not.toBe(of({}));
        expect(of({ maps: { color: "picture" } })).not.toBe(of({}));
    });

    it("of a model that isn't there is nothing to draw", () => {
        expect(words({ kind: "model", src: "m.glb" })).toEqual([0, 0]);
    });
});

const NOTHING = { does: 0, drawn: [] };

/** A renderer that needs two pipelines for all it is told of, on a device that compiles beside the page. */
function fake(browser = true) {
    const log: string[] = [];
    const finish: (() => void)[] = [];
    const device = {
        createRenderPipeline: (d: { label: string }) => { log.push(`stops for ${d.label}`); return d.label; },
        createRenderPipelineAsync: (d: { label: string }) => new Promise<string>((resolve) => { log.push(`starts ${d.label}`); finish.push(() => resolve(`made ${d.label}`)); }),
    };
    let missing = 0;
    const kept: unknown[] = [];
    const r = {
        gpu_device: () => (browser ? device : null),
        prepare3d: () => { missing = 2; },
        missing3d: () => missing,
        make3d: (keep: boolean) => {
            if (!browser) log.push("compiles");
            else for (const label of ["a", "b"]) { const made = device.createRenderPipeline({ label }); if (keep) kept.push(made); }
            if (keep) missing = 0;
        },
    };
    return { r, pipelines: new Pipelines3D(r as unknown as Renderer), log, kept, device, finish: () => finish.splice(0).forEach((f) => f()) };
}

describe("pipelines of what is going to be drawn", () => {
    it("are compiled beside the page, and settle when they are there", async () => {
        const { pipelines, log, kept, device, finish } = fake();
        const own = device.createRenderPipeline;
        let ready = false;
        const done = pipelines.prepare(NOTHING).then(() => (ready = true));
        await Promise.resolve();
        expect(log).toEqual(["starts a", "starts b"]);
        expect(ready).toBe(false);
        // The device answers for itself meanwhile: a frame may draw.
        expect(device.createRenderPipeline).toBe(own);
        finish();
        await done;
        expect(kept).toEqual(["made a", "made b"]);
        expect(log).toHaveLength(2);
    });

    it("wait for another renderer's on the same device, whose list of missing ones is theirs too", async () => {
        const { r, pipelines, log, kept, finish } = fake();
        const missing = vi.spyOn(r, "missing3d");
        const second = new Pipelines3D({ ...r } as unknown as Renderer);
        const done = pipelines.prepare(NOTHING);
        await Promise.resolve();
        const after = second.compile();
        // Asking again would replace the list the first is halfway through.
        expect(missing).toHaveBeenCalledTimes(1);
        finish();
        await Promise.all([done, after]);
        expect(missing).toHaveBeenCalledTimes(2);
        expect(kept).toEqual(["made a", "made b"]);
        expect(log).toHaveLength(2);
    });

    it("are left to the frame where one can't be compiled", async () => {
        const { pipelines, device } = fake();
        device.createRenderPipelineAsync = () => Promise.reject(new Error("no"));
        await expect(pipelines.prepare(NOTHING)).resolves.toBeUndefined();
    });

    it("are compiled at once where there is no page", async () => {
        const { pipelines, log } = fake(false);
        await pipelines.prepare(NOTHING);
        await pipelines.compile();
        expect(log).toEqual(["compiles"]);
    });
});
