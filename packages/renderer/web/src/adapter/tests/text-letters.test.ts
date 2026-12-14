import { describe, expect, it } from "vitest";
import { fillOps, Graphics2D, type TextSegment } from "@motionscript/core";
import type { Node } from "../../doc";
import { WgpuRenderContext } from "../context";

function drawn(paint: (ctx: WgpuRenderContext) => void): Node[] {
    const ctx = new WgpuRenderContext(400, 300, (text, size) => ({ width: text.length * size * 0.5, height: size }));
    ctx.execute(() => paint(ctx));
    const out: Node[] = [];
    const walk = (n: Node) => {
        out.push(n);
        n.children.forEach(walk);
    };
    walk(ctx.doc.root);
    return out;
}

const posed = { start: 1, end: 2, x: 0.1, y: 0.5, scale: 1.2, rotation: 15, opacity: 0.5, blur: 0.05 };
const base = { text: "abc", fontFamily: "Inter", fontSize: 40, width: 100, height: 60, letters: [posed] };

describe("posed letters", () => {
    it("reach the text node, y turned down", () => {
        const nodes = drawn((ctx) => ctx.draw(new Graphics2D().text(base as never).fill("#ffffff" as never)));
        const text = nodes.find((n) => n.kind === "text")!;
        expect(text.text!.letters).toEqual([{ ...posed, y: -0.5 }]);
    });

    it("ride along with styled runs", () => {
        const red = fillOps.resolve("#ff0000" as never);
        const segment = (text: string): TextSegment => ({ text, fontWeight: 400, letterSpacing: 0, opacity: 1, fill: red, stroke: [] });
        const nodes = drawn((ctx) => ctx.draw(new Graphics2D().text({ ...base, segments: [segment("ab"), segment("c")] } as never)));
        const text = nodes.find((n) => n.kind === "text")!;
        expect(text.text!.runs.length).toBe(2);
        expect(text.text!.letters).toEqual([{ ...posed, y: -0.5 }]);
    });

    it("are left out on a path, which places every glyph itself", () => {
        const nodes = drawn((ctx) => ctx.draw(new Graphics2D().text({ ...base, path: "M0 0 L100 0" } as never).fill("#ffffff" as never)));
        expect(nodes.find((n) => n.kind === "text")!.text!.letters).toBeUndefined();
    });
});

describe("a node's blur", () => {
    it("is a blur layer of half its radius around what the node draws", () => {
        const nodes = drawn((ctx) => {
            ctx.begin({ id: "n" } as never);
            ctx.transform({ x: 0, y: 0, width: 10, height: 10, blur: 8 });
            ctx.draw(new Graphics2D().rect({ width: 10, height: 10 } as never).fill("#ffffff" as never));
            ctx.end();
        });
        const layer = nodes.find((n) => n.filter)!;
        expect(layer.filter).toEqual({ kind: "blur", sigma: 4 });
        expect(layer.children.length).toBeGreaterThan(0);
    });

    it("adds no layer at 0", () => {
        const nodes = drawn((ctx) => {
            ctx.begin({ id: "n" } as never);
            ctx.transform({ x: 0, y: 0, width: 10, height: 10, blur: 0 });
            ctx.end();
        });
        expect(nodes.some((n) => n.filter)).toBe(false);
    });
});
