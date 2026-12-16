import { describe, expect, it } from "vitest";

import { Doc, type Paint } from "../doc";
import { AwaitedPrograms, docShaders } from "../frame-shaders";
import type { UserProgram } from "../user-shaders";

const shader = (source: string): Paint => ({ kind: "shader", source, uniforms: {}, box: [0, 0, 1, 1], time: 0 });
const solid: Paint = { kind: "solid", color: [1, 1, 1, 1] };

describe("docShaders", () => {
    it("lists the fills, strokes, text runs, brushes and WGSL effects a doc draws with", () => {
        const doc = new Doc(100, 100, [0, 0, 0, 1]);
        const g = doc.group(doc.root);
        doc.rect(g, { w: 1, h: 1, fill: shader("fill"), stroke: { paint: shader("stroke"), width: 1 } });
        doc.rect(g, { w: 1, h: 1, fill: solid, effects: [{ type: "shader", source: "effect" }, { type: "shader", source: "sksl", language: "sksl" }, { type: "blur" }] });
        doc.textNode(g, { text: { runs: [{ text: "a", family: "Inter", size: 10, paint: shader("text") }] } });
        doc.ribbonNode(g, { ribbon: { spines: [], cap: "round", reach: 0, brush: { source: "brush", uniforms: {}, textures: [], seed: 0, time: 0, weight: 1 } } });

        expect(docShaders(doc)).toEqual([
            { scope: "fill", source: "fill" },
            { scope: "fill", source: "stroke" },
            { scope: "effect", source: "effect" },
            { scope: "fill", source: "text" },
            { scope: "brush", source: "brush" },
        ]);
    });

    it("lists nothing for a doc of plain paints", () => {
        const doc = new Doc(100, 100, [0, 0, 0, 1]);
        doc.rect(doc.root, { w: 1, h: 1, fill: solid });
        expect(docShaders(doc)).toEqual([]);
    });
});

/** A program the test settles by hand. */
function program(state: UserProgram["state"]): UserProgram & { finish(): void } {
    let finish!: () => void;
    const p = {
        id: 0,
        scope: "sky",
        report: { ok: true },
        state,
        browser: [],
        settled: new Promise<void>((r) => (finish = r)),
        finish: () => {
            p.state = "ready";
            finish();
        },
    };
    return p as unknown as UserProgram & { finish(): void };
}

describe("AwaitedPrograms", () => {
    it("is ready at once when nothing named is compiling", () => {
        const awaited = new AwaitedPrograms();
        awaited.named(program("ready"));
        awaited.named(program("failed"));
        expect(awaited.whenReady()).toBeNull();
    });

    it("waits for every named program still compiling, then is ready", async () => {
        const awaited = new AwaitedPrograms();
        const sky = program("compiling"), fill = program("compiling");
        awaited.named(sky);
        awaited.named(fill);
        const ready = awaited.whenReady();
        expect(ready).not.toBeNull();

        let settled = false;
        void ready!.then(() => (settled = true));
        sky.finish();
        await Promise.resolve();
        expect(settled).toBe(false);
        fill.finish();
        await ready;
        expect(awaited.whenReady()).toBeNull();
    });

    it("keeps waiting on a program named by an earlier frame, which an unchanged scene does not name again", () => {
        const awaited = new AwaitedPrograms();
        awaited.named(program("compiling"));
        expect(awaited.whenReady()).not.toBeNull();
        expect(awaited.whenReady()).not.toBeNull();
    });
});
