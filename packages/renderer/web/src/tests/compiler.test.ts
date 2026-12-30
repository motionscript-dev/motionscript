import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Renderer } from "../../pkg/ms_renderer.js";
import { Compiler } from "../compiler";
import { EffectPrograms } from "../effects/_programs";

beforeEach(() => vi.stubGlobal("navigator", { hardwareConcurrency: 4 }));
afterEach(() => vi.unstubAllGlobals());

const turn = () => new Promise((resolve) => setTimeout(resolve));

/** Renderers of one device, whose effects take a pipeline each, the first two. */
function fake() {
    const log: string[] = [];
    const finish = new Map<string, (refused?: boolean) => void>();
    const device = {
        createRenderPipeline: (d: { label: string }): unknown => `stops for ${d.label}`,
        createRenderPipelineAsync: (d: { label: string }) => new Promise((resolve, reject) => {
            log.push(`starts ${d.label}`);
            finish.set(d.label, (refused) => (refused ? reject(new Error("lost")) : resolve(`made ${d.label}`)));
        }),
    };
    const made = new Map<number, unknown[]>();
    const passes = (index: number) => (index === 0 ? ["0", "0 before"] : [`${index}`]).map((label) => device.createRenderPipeline({ label }));
    const renderer = () => ({ gpu_device: () => device, effect_ask: passes, effect_make: (index: number) => void made.set(index, passes(index)) }) as unknown as Renderer;
    const end = async (label: string, refused?: boolean) => { finish.get(label)!(refused); await turn(); };
    return { device, renderer, log, made, end };
}

describe("compiling beside the page", () => {
    it("leaves half the cores to it", async () => {
        const { renderer, log, end } = fake();
        const compiler = Compiler.of(renderer())!;
        for (const label of ["a", "b", "c"]) void compiler.run(() => compiler.make({ label }));
        expect(log).toEqual(["starts a", "starts b"]);
        await end("b");
        expect(log).toEqual(["starts a", "starts b", "starts c"]);
    });

    it("says how far it is, from when it last had nothing to do", async () => {
        const { renderer, end } = fake();
        const compiler = Compiler.of(renderer())!;
        expect(Compiler.progress()).toBeNull();
        let next = false;
        for (const label of ["a", "b", "c"]) void compiler.run(() => compiler.make({ label }));
        void compiler.free().then(() => (next = true));
        await turn();
        expect([Compiler.progress(), next]).toEqual([{ done: 0, total: 3 }, false]);
        await end("b");
        expect([Compiler.progress(), next]).toEqual([{ done: 1, total: 3 }, true]);
        await end("a");
        await end("c");
        expect(Compiler.progress()).toBeNull();
        void compiler.run(() => compiler.make({ label: "d" }));
        expect(Compiler.progress()).toEqual({ done: 0, total: 1 });
    });

    it("goes on after one that fails", async () => {
        vi.stubGlobal("navigator", { hardwareConcurrency: 1 });
        const { renderer, log, end } = fake();
        const compiler = Compiler.of(renderer())!;
        const first = compiler.run(() => compiler.make({ label: "a" })).catch((e: Error) => e.message);
        void compiler.run(() => compiler.make({ label: "b" }));
        await end("a", true);
        expect(await first).toBe("lost");
        expect(log).toEqual(["starts a", "starts b"]);
    });
});

describe("a built-in effect", () => {
    it("is compiled where a clip has it, and waited for only where it is drawn with", async () => {
        const { renderer, log, made, end } = fake();
        const programs = new EffectPrograms(renderer());
        expect(log).toEqual([]);
        programs.prepare(0);
        expect(log).toEqual(["starts 0", "starts 0 before"]);
        expect(programs.lacking()).toBeNull();
        programs.use(3);
        let whole = false;
        void programs.lacking()!.then(() => (whole = true));
        expect(log).toContain("starts 3");
        await end("0");
        await end("0 before");
        expect(made.get(0)).toEqual(["made 0", "made 0 before"]);
        expect(whole).toBe(false);
        await end("3");
        expect(whole).toBe(true);
        expect(programs.lacking()).toBeNull();
        programs.prepare(3);
        expect([...made.keys()]).toEqual([0, 3]);
        expect(log).toHaveLength(3);
    });

    it("is every renderer's on the device, once", async () => {
        const { renderer, log, end } = fake();
        new EffectPrograms(renderer()).prepare(0);
        const second = new EffectPrograms(renderer());
        second.use(0);
        expect(log).toHaveLength(2);
        await end("0");
        await end("0 before");
        expect(second.lacking()).toBeNull();
    });

    it("that fails to compile holds no frame: the one drawn with it makes it, and tells of it", async () => {
        const { renderer, made, end } = fake();
        const programs = new EffectPrograms(renderer());
        programs.use(1);
        const wait = programs.lacking();
        await end("1", true);
        await wait;
        expect(programs.lacking()).toBeNull();
        expect(made.size).toBe(0);
    });
});
