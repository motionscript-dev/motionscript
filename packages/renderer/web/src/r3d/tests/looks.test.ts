import { describe, expect, it } from "vitest";
import { Mat, Tone, type Look3D } from "@motionscript/core";

import type { Renderer } from "../../../pkg/ms_renderer.js";
import type { ModelFile } from "../gltf";
import { encodeLook3D, Pipelines3D, readLook3D } from "../looks";

const words = (look: Look3D) => [...encodeLook3D(readLook3D(look))];

describe("a look", () => {
    it("is what a frame does, or a drawable's kind and its material", () => {
        expect(words({ kind: "frame", fog: true, reflections: true })).toEqual([5, 0, 0, 0]);
        expect(words({ kind: "frame", shadows: true })).toEqual([16, 0, 0, 0]);
        expect(words({ kind: "frame", tone: Tone.shader("fn tone") }).slice(0, 3)).toEqual([0, 0, 1]);
        expect(words({ kind: "sprite", material: Mat.lit({}) }).slice(0, 5)).toEqual([0, 0, 0, 1, 3]);
    });

    it("differs by what compiles differently", () => {
        const of = (material: object) => words({ kind: "mesh", material: Mat.lit(material) }).join();
        expect(of({ coat: {} })).not.toBe(of({}));
        expect(of({ maps: { color: "picture" } })).not.toBe(of({}));
        expect(words({ kind: "mesh", material: Mat.lit({}), colored: true })).not.toEqual(words({ kind: "mesh", material: Mat.lit({}) }));
    });

    it("of a model with its clusters is drawn by them where it is large enough", () => {
        const kindOf = (prepared: boolean, copies: number) => {
            const geometry = { type: "buffer", position: [], index: { length: 300_000 }, prepared };
            const file = { nodes: [{ mesh: 0, instances: new Float32Array(16 * copies) }], meshes: [{ primitives: [{ kind: "mesh", material: 0, geometry }] }], materials: [{ material: Mat.lit({}) }] };
            return readLook3D({ kind: "model", src: "m.glb" }, file as unknown as ModelFile).drawn.map((d) => d.kind);
        };
        expect([kindOf(true, 20), kindOf(true, 19), kindOf(false, 20)]).toEqual([["clusters"], ["mesh"], ["mesh"]]);
    });

    it("of a model that isn't there is nothing to draw", () => {
        expect(words({ kind: "model", src: "m.glb" })).toEqual([0, 0, 0, 0]);
    });
});

const NOTHING = { does: 0, drawn: [] };

/** Renderers on a device that compiles beside the page, each needing two pipelines for all it is told of; they share those, as `Shared3D` does. */
function fake(browser = true) {
    const log: string[] = [];
    const finish: ((refused?: string) => void)[] = [];
    const stops = (d: { label: string }) => { log.push(`stops for ${d.label}`); return d.label; };
    const starts = (kind: string) => (d: { label: string }) => new Promise<string>((resolve, reject) => {
        log.push(`starts ${d.label}`);
        finish.push((refused) => (refused ? reject(new Error(refused)) : resolve(`${kind} ${d.label}`)));
    });
    const device = { createRenderPipeline: stops, createComputePipeline: stops, createRenderPipelineAsync: starts("made"), createComputePipelineAsync: starts("computes") };
    /** What a label says is computed is. */
    const create = (label: string) => (label.startsWith("rays") ? device.createComputePipeline({ label, compute: {} } as never) : device.createRenderPipeline({ label }));
    let wanted: string[] = [], ticket = 0;
    const queued: string[] = [], asked = new Map<number, string>(), kept = new Map<string, unknown>();
    const renderer = () => {
        const lacks = new Set<string>();
        const r = {
            gpu_device: () => (browser ? device : null),
            prepare3d: () => { wanted.push("a", "b"); },
            draw: (label: string) => { if (!kept.has(label)) { lacks.add(label); wanted.push(label); } },
            unprepared3d: () => wanted.length > 0,
            ask3d: () => {
                const missing = [...new Set(wanted)].filter((label) => !kept.has(label) && ![...asked.values(), ...queued].includes(label));
                wanted = [];
                if (!browser) { log.push(`compiles ${missing.join()}`); return 0; }
                queued.push(...missing);
                return missing.length;
            },
            begin3d: () => {
                const label = queued.shift();
                if (label === undefined) return undefined;
                create(label);
                asked.set(ticket, label);
                return ticket++;
            },
            take3d: (of: number, refused?: string) => {
                const label = asked.get(of);
                if (label === undefined) return false;
                asked.delete(of);
                kept.set(label, refused ?? create(label));
                return true;
            },
            lacking3d: () => { for (const label of lacks) if (kept.has(label)) lacks.delete(label); return lacks.size; },
        };
        return { r, pipelines: new Pipelines3D(r as unknown as Renderer) };
    };
    const settle = async (refused?: string) => { finish.splice(0).forEach((f) => f(refused)); await new Promise((resolve) => setTimeout(resolve)); };
    return { ...renderer(), another: renderer, log, kept, device, settle };
}

describe("pipelines of what is drawn", () => {
    it("are compiled beside the page, ahead of the frame", async () => {
        const { pipelines, log, kept, device, settle } = fake();
        const own = device.createRenderPipeline;
        pipelines.prepare(NOTHING);
        pipelines.prepare(NOTHING);
        expect(log).toEqual([]);
        await Promise.resolve();
        // Both looks' in one round, each once.
        expect(log).toEqual(["starts a", "starts b"]);
        // The device answers for itself meanwhile: a frame may draw.
        expect(device.createRenderPipeline).toBe(own);
        await settle();
        expect([...kept]).toEqual([["a", "made a"], ["b", "made b"]]);
        expect(log).toHaveLength(2);
    });

    it("that a frame lacked are waited for, and no others", async () => {
        const { r, pipelines, log, settle } = fake();
        pipelines.prepare(NOTHING);
        await Promise.resolve();
        r.draw("a");
        r.draw("c");
        pipelines.compile();
        expect(log).toEqual(["starts a", "starts b", "starts c"]);
        let whole = false;
        const done = pipelines.whole().then(() => (whole = true));
        await Promise.resolve();
        expect(whole).toBe(false);
        await settle();
        await done;
        await fake().pipelines.whole();
    });

    it("are every renderer's on the device, also once the one that asked is gone", async () => {
        const { pipelines, another, log, kept, settle } = fake();
        const { r, pipelines: second } = another();
        pipelines.prepare(NOTHING);
        await Promise.resolve();
        r.draw("a");
        second.compile();
        expect(log).toEqual(["starts a", "starts b"]);
        const whole = second.whole();
        pipelines.stop();
        await settle();
        await whole;
        expect(kept.get("a")).toBe("made a");
    });

    it("that compute are compiled beside the page too", async () => {
        const { r, pipelines, log, kept, settle } = fake();
        r.draw("rays");
        r.draw("a");
        pipelines.compile();
        expect(log).toEqual(["starts rays", "starts a"]);
        const whole = pipelines.whole();
        await settle();
        await whole;
        expect([kept.get("rays"), kept.get("a")]).toEqual(["computes rays", "made a"]);
    });

    it("the device refuses are told of, and not waited for", async () => {
        const { r, pipelines, kept, settle } = fake();
        r.draw("a");
        pipelines.compile();
        const whole = pipelines.whole();
        await settle("too much of it");
        await whole;
        expect(kept.get("a")).toBe("too much of it");
    });

    it("nothing is compiling are an error rather than a wait without end", async () => {
        const { r, pipelines } = fake();
        r.draw("a");
        await expect(pipelines.whole()).rejects.toThrow("waits for 1 pipelines");
    });

    it("are waited for no more once the renderer goes", async () => {
        const { r, pipelines, settle } = fake();
        r.draw("a");
        pipelines.compile();
        const whole = pipelines.whole();
        pipelines.stop();
        await settle();
        await expect(whole).resolves.toBeUndefined();
    });

    it("are compiled at once where there is no page", async () => {
        const { pipelines, log } = fake(false);
        pipelines.prepare(NOTHING);
        await Promise.resolve();
        expect(log).toEqual(["compiles a,b"]);
    });
});
