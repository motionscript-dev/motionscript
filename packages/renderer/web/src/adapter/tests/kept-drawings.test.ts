import { beforeEach, describe, expect, it } from "vitest";
import { Fills, Graphics2D, withTheme } from "@motionscript/core";
import { WgpuBackend } from "../../backend-wgpu";
import type { Node } from "../../doc";
import { WgpuRenderContext } from "../context";

const context = () => new WgpuRenderContext(400, 300, () => ({ width: 0, height: 0 }));

/** What a frame draws, without ids and the groups that only hold others. */
function picture(ctx: WgpuRenderContext, draw: () => void): unknown[] {
    ctx.execute(draw);
    const plain = (n: Node): unknown[] => {
        const { id: _, dirty: __, children, ...own } = n;
        const inner = children.flatMap(plain);
        const holds = n.kind === "group" && n.transform.every((v, i) => v === [1, 0, 0, 1, 0, 0][i]) && n.opacity === 1 && !n.clip && !n.mask && !n.filter;
        return holds ? inner : [{ ...own, children: inner }];
    };
    return plain(ctx.doc.root);
}

const TILES = 20;
const tiles = (state: (i: number) => Record<string, unknown> = () => ({}), fill: (i: number) => unknown = () => "#f80") => {
    const g = new Graphics2D();
    for (let i = 0; i < TILES; i++) {
        g.path({ data: Object.freeze([{ type: "M", x: i, y: 0 }, { type: "L", x: i + 30, y: 9 }, { type: "L", x: i, y: 20 }, { type: "Z" }]) as never, ...state(i) })
            .fill(fill(i) as never).stroke({ weight: 0.4, fill: "white", align: "center" });
    }
    return g;
};

describe("a Graphics2D drawn again", () => {
    let ctx: WgpuRenderContext;
    beforeEach(() => { ctx = context(); });
    /** Draws `g` until it is kept, and gives its nodes. */
    const settle = (g: Graphics2D) => {
        for (let i = 0; i < 2; i++) ctx.execute(() => ctx.draw(g));
        return paths();
    };
    const paths = () => ctx.doc.nodes.filter((n) => n.kind === "path" || n.kind === "rect");
    /** That `ctx` draws what a context that has seen nothing does. */
    const right = (draw: (c: WgpuRenderContext) => void) => {
        const fresh = context();
        const want = picture(fresh, () => draw(fresh));
        expect(want.length).toBeGreaterThan(0);
        expect(picture(ctx, () => draw(ctx))).toEqual(want);
    };

    it("is the nodes it was, under another view", () => {
        const g = tiles().scale(2, { x: 5, y: 6 }), before = settle(g);
        expect(before.length).toBe(2 * TILES);
        right((c) => c.draw(g.scale(3, { x: 5, y: 6 })));
        expect(paths().every((n, i) => n === before[i])).toBe(true);
    });

    it("follows what its author changed in it", () => {
        const at = { x: 0 }, state: Record<string, unknown> = { y: 4 }, fill = { type: "solid", color: "#123456" };
        const g = tiles((i) => (i === 7 ? state : at), (i) => (i === 3 ? fill : "#f80"));
        settle(g);
        state.y = 5;
        right((c) => c.draw(g));
        settle(g);
        fill.color = "#654321";
        right((c) => c.draw(g));
        settle(g);
        state.rotation = 20;
        right((c) => c.draw(g));
        settle(g);
        g.rect({ width: 9, height: 9 }).fill("blue");
        right((c) => c.draw(g));
    });

    it("follows an outline of commands that may change", () => {
        const data = [{ type: "M", x: 0, y: 0 }, { type: "L", x: 30, y: 9 }, { type: "L", x: 0, y: 20 }, { type: "Z" }];
        const g = tiles((i) => (i === 2 ? { data } : {}));
        settle(g);
        data[1].x = 60;
        right((c) => c.draw(g));
    });

    it("follows the opacity, the theme and the nodes before it", () => {
        const g = tiles(undefined, (i) => (i ? "#f80" : "accent"));
        const themed = (accent: string, before: number) => (c: WgpuRenderContext) => withTheme({ colors: { accent } }, () => {
            for (let i = 0; i < before; i++) c.draw(new Graphics2D().rect({ width: 5, height: 5 }).fill("red"));
            c.draw(g);
        });
        for (const [accent, before] of [["#ff0000", 0], ["#ff0000", 0], ["#ff0000", 0], ["#00ff00", 0], ["#00ff00", 2], ["#00ff00", 2], ["#00ff00", 1]] as const) right(themed(accent, before));
        settle(g);
        right((c) => c.draw(g.opacity(0.5)));
    });

    it("sets thin square outlines on the pixels of each view", () => {
        const g = new Graphics2D();
        for (let i = 0; i < TILES; i++) g.rect({ x: i * 3.3, width: 41, height: 21 }).stroke({ weight: 1.3, fill: "red", align: "center" });
        settle(g);
        for (const scale of [1, 1.3, 1.31, 4]) right((c) => c.draw(g.scale(scale, { x: 0, y: 0 })));
    });

    it("draws shapes a little apart as a fresh drawing at that scale does", () => {
        const g = new Graphics2D();
        for (let i = 0; i < TILES; i++) g.rect({ x: i * 11, width: 10, height: 20 });
        g.fill("red");
        settle(g);
        for (const scale of [1, 1.9, 2.1, 9, 2.1, 1.9, 0.5]) right((c) => c.draw(g.scale(scale, { x: 0, y: 0 })));
        settle(g);
        for (const scale of [9, 1]) right((c) => c.draw(g.scale(scale, { x: 0, y: 0 })));
    });

    it("measures a fill over the frame by where it is seen", () => {
        const fill = Fills.linearGradient(["red", "blue"], { space: "global" });
        const g = tiles(undefined, () => fill);
        settle(g);
        for (const scale of [1, 2]) right((c) => c.draw(g.scale(scale, { x: 0, y: 0 })));
    });

    it("leaves its last shape for the paint after it", () => {
        const g = tiles();
        settle(g);
        right((c) => {
            c.draw(g);
            c.draw(new Graphics2D().stroke({ weight: 3, fill: "lime", align: "center" }));
        });
    });
});

describe("the backend", () => {
    const CREATE = 1;
    /** A backend whose renderer notes the nodes it is told of. */
    function noting() {
        const memory = new WebAssembly.Memory({ initial: 16 }), backend = new WgpuBackend();
        const made: number[] = [];
        const renderer = {
            effect_names: () => [], gpu_device: () => null, delta_buffer: () => 0, delta_capacity: () => 4096,
            apply: (words: number) => {
                const w = new Uint32Array(memory.buffer, 0, words);
                for (let i = 0; i + 2 < words; i++) if (w[i] === CREATE && w[i + 2] < 7 && (w[i + 3] === 4 || w[i + 3] === 3)) made.push(w[i + 1]);
            },
        };
        backend.attach(renderer as never, memory, 400, 300);
        return { sync: (ctx: WgpuRenderContext) => { made.length = 0; backend.sync(ctx.doc); return made.length; } };
    }

    it("is told of a drawing once, and again where something else took its place", () => {
        const ctx = context(), a = noting(), b = noting(), g = tiles();
        const frame = (draw: () => void) => ctx.execute(draw);
        frame(() => ctx.draw(g));
        const all = a.sync(ctx);
        expect(all).toBeGreaterThanOrEqual(2 * TILES);
        frame(() => ctx.draw(g));
        a.sync(ctx);
        frame(() => ctx.draw(g));
        expect(a.sync(ctx)).toBeLessThan(5);
        expect(b.sync(ctx)).toBeGreaterThanOrEqual(2 * TILES);
        frame(() => {});
        a.sync(ctx);
        frame(() => ctx.draw(g));
        expect(a.sync(ctx)).toBeGreaterThanOrEqual(2 * TILES);
    });
});
