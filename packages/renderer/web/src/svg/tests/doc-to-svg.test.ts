import { describe, expect, it } from "vitest";
import { Fills, Graphics2D, type NodeRenderState } from "@motionscript/core";
import { initSync, MsText } from "../../../pkg/ms_renderer.js";
import { Doc, type Node } from "../../doc";
import { WgpuRenderContext } from "../../adapter/context";
import { partsToSvg, type SvgHooks } from "../doc-to-svg";
import { cloneInto, sceneParts } from "../parts";
import { decode, polyline, textOutlines } from "../text-outlines";

const state = (id: string): NodeRenderState => ({
    id, rects: {}, elapsed: 0, recorded: 0, dt: 0, velocity: { x: 0, y: 0 }, direction: 0, speed: 0, angularVelocity: 0, scaleVelocity: 0,
});

/** A 400×300 frame drawn by `draw`, written whole or as the picked nodes. */
function svgOf(draw: (ctx: WgpuRenderContext) => void, opts: { nodes?: string[]; hooks?: SvgHooks; text?: "outlines" | "text" } = {}) {
    const ctx = new WgpuRenderContext(400, 300, (text, size) => ({ width: text.length * size * 0.5, height: size }));
    ctx.execute(() => draw(ctx));
    const parts = sceneParts(ctx.scene!, opts.nodes);
    return partsToSvg(parts, opts.hooks ?? {}, { viewBox: opts.nodes ? undefined : [-200, -150, 400, 300], text: opts.text });
}

/** `g` drawn as engine node `id`, at (x, y) in frame space (y down). */
function node(ctx: WgpuRenderContext, id: string, g: Graphics2D, at: { x?: number; y?: number; rotation?: number } = {}) {
    ctx.begin(state(id));
    try {
        ctx.transform({ x: at.x ?? 0, y: at.y ?? 0, rotation: at.rotation ?? 0 });
        ctx.draw(g);
    } finally {
        ctx.end();
    }
}

describe("a frame as SVG", () => {
    it("writes the frame's box, a rect as a rect, a stroke as stroke attributes", () => {
        const { svg, viewBox } = svgOf((ctx) => node(ctx, "a", new Graphics2D().rect({ width: 40, height: 30 }).fill("#ff0000").stroke({ weight: 4, fill: "#0000ff", align: "center" } as never), { x: 10 }));
        expect(viewBox).toEqual([-200, -150, 400, 300]);
        expect(svg).toMatch(/^<svg xmlns="http:\/\/www.w3.org\/2000\/svg"[^>]* width="400" height="300" viewBox="-200 -150 400 300"/);
        // The node at (10, 0), the rect's box about its centre; fill and stroke one element.
        expect(svg).toContain(`<g transform="matrix(1 0 0 1 10 0)"><g transform="matrix(1 0 0 1 -20 -15)"><rect width="40" height="30" fill="#ff0000" stroke="#0000ff" stroke-width="4"/></g></g>`);
    });

    it("bounds the picked nodes, with their ancestors' transforms, and leaves the rest out", () => {
        const { svg, viewBox } = svgOf((ctx) => {
            node(ctx, "other", new Graphics2D().ellipse({ width: 50, height: 50 }).fill("#00ff00"));
            ctx.begin(state("parent"));
            ctx.transform({ x: 100, y: 0 });
            node(ctx, "child", new Graphics2D().rect({ width: 20, height: 10 }).fill("#ff0000"));
            ctx.end();
        }, { nodes: ["child"] });
        expect(svg).not.toContain("#00ff00");
        expect(svg).toContain("#ff0000");
        // Centred at (100, 0), y down: 20 × 10 around it, in whole px.
        expect(viewBox).toEqual([90, -5, 20, 10]);
    });

    it("writes a gradient in the shape's own space", () => {
        const { svg } = svgOf((ctx) => node(ctx, "g", new Graphics2D().rect({ width: 100, height: 50 }).fill(Fills.linearGradient(["#ff0000", "#0000ff"]))));
        expect(svg).toMatch(/<linearGradient id="paint\d+" x1="0" y1="0" x2="100" y2="50" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#ff0000"\/><stop offset="1" stop-color="#0000ff"\/><\/linearGradient>/);
        expect(svg).toMatch(/<g transform="matrix\(1 0 0 1 -50 -25\)"><rect width="100" height="50" fill="url\(#paint\d+\)"/);
    });

    it("writes a union as one path and a cut through a mask", () => {
        const both = (op: "union" | "subtract") => svgOf((ctx) => {
            ctx.begin(state("b"));
            ctx.beginBoolean(op);
            ctx.draw(new Graphics2D().rect({ width: 60, height: 60 }));
            ctx.draw(new Graphics2D().ellipse({ x: 30, width: 40, height: 40 }));
            ctx.endBoolean();
            ctx.draw(new Graphics2D().fill("#ff0000"));
            ctx.end();
        }).svg;
        const union = both("union");
        expect(union).not.toContain("<mask");
        expect(union).toMatch(/<path d="M[^"]*ZM[^"]*Z" fill="#ff0000"\/>/);
        const cut = both("subtract");
        expect(cut).toMatch(/<mask id="mask\d+"[^>]*><rect [^>]*fill="#000"\/><path d="[^"]*" fill="#fff"\/><path d="[^"]*" fill="#000"\/><\/mask>/);
        expect(cut).toMatch(/<rect [^>]*mask="url\(#mask\d+\)" fill="#ff0000"\/>/);
    });

    it("hands a shader fill to the raster hook over its box, and counts it", () => {
        const shader = { type: "shader", language: "wgsl", source: "fn fill(p: vec2f) -> vec4f { return vec4f(1.0); }" };
        const boxes: number[][] = [];
        const draw = (ctx: WgpuRenderContext) => node(ctx, "s", new Graphics2D().rect({ width: 40, height: 20 }).fill(shader as never), { x: 50 });
        const out = svgOf(draw, { hooks: { raster: (_n, _m, box) => (boxes.push(box), "data:image/png;base64,AAAA") } });
        expect(out.rasterized).toBe(1);
        expect(boxes).toEqual([[30, -10, 40, 20]]);
        // Drawn in the frame's space: the node's own transform undone around it.
        expect(out.svg).toContain(`<g transform="matrix(1 0 0 1 50 0)"><image transform="matrix(1 0 0 1 -50 0)" x="30" y="-10" width="40" height="20" preserveAspectRatio="none" xlink:href="data:image/png;base64,AAAA"/>`);
        expect(svgOf(draw).skipped).toBe(1);
    });
});

// The web tsconfig has no Node types: read the files through an untyped import.
const { readFileSync } = await import("node:fs" as string);
const bytes = (path: string): Uint8Array => readFileSync(new URL(path, import.meta.url));

describe("text", () => {
    initSync({ module: bytes("../../../pkg/ms_renderer_bg.wasm") });
    const shaper = new MsText();
    shaper.register_font(bytes("../../../../../e2e/fonts/inter/inter-regular.ttf"), "Inter");
    const hooks: SvgHooks = { textOutlines: (spec) => textOutlines(shaper, spec) };
    const text = (ctx: WgpuRenderContext) => node(ctx, "t", new Graphics2D().text({ text: "Hello", fontFamily: "Inter", fontSize: 40 }).fill("#112233"));

    it("writes glyphs as one path per run, laid out where the renderer draws them", () => {
        const { svg } = svgOf(text, { hooks, nodes: ["t"] });
        const d = /<path d="([^"]+)" fill="#112233"\/>/.exec(svg)?.[1];
        expect(d).toBeDefined();
        // Five glyphs, each its own contours.
        expect((d!.match(/M/g) ?? []).length).toBeGreaterThanOrEqual(5);
        const [, x, y, w] = /viewBox="(-?\d+) (-?\d+) (\d+)/.exec(svg)!.map(Number);
        // Centred on the node: about as far left of it as right.
        expect(Math.abs(x + (x + w))).toBeLessThan(6);
        expect(y).toBeLessThan(0);
    });

    it("writes <text> an editor can retype when asked", () => {
        const { svg } = svgOf(text, { hooks, text: "text" });
        expect(svg).toMatch(/<text xml:space="preserve" x="-?[\d.]+" y="[\d.]+"><tspan font-family="Inter" font-size="40" fill="#112233">Hello<\/tspan><\/text>/);
    });

    it("decodes the shaper's flat result and flattens a path for text along it", () => {
        expect(decode(new Float32Array([12, 1, 0, 3, -5, 4, 10, 1, 0, 2, 2, 0, 1, 1, 2, 3, 4]))).toEqual({
            size: 12,
            lines: [{ start: 0, end: 3, left: -5, baseline: 4, width: 10 }],
            runs: [{ run: 0, path: { verbs: Uint8Array.from([0, 1]), points: Float32Array.from([1, 2, 3, 4]) } }],
        });
        const flat = polyline({ verbs: Uint8Array.from([0, 1, 0, 1]), points: Float32Array.from([0, 0, 10, 0, 0, 5, 10, 5]) });
        expect(Array.from(flat)).toEqual([0, 0, 10, 0, NaN, NaN, 0, 5, 10, 5]);
    });
});

describe("a part copied into a doc of its own", () => {
    it("keeps the subtree and gives its images to the new doc", () => {
        const from = new Doc(100, 100, [0, 0, 0, 1]);
        const image = from.addImage(null, 4, 4);
        image.version = 77;
        const g = from.group(from.root, { opacity: 0.5 });
        from.rect(g, { w: 10, h: 10, fill: { kind: "image", image, box: [0, 0, 10, 10] } });
        const to = new Doc(100, 100, [0, 0, 0, 0]);
        to.group(to.root);
        const copy = cloneInto(to, g, to.root);
        expect(copy.opacity).toBe(0.5);
        const leaf = copy.children[0] as Node;
        expect(leaf.kind).toBe("rect");
        const paint = leaf.fill as { image: { id: number; version: number } };
        expect(paint.image).toBe(to.images[0]);
        expect(paint.image.version).toBe(77);
        expect(to.nodes).toContain(leaf);
    });
});
