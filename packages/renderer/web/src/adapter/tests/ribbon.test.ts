import { describe, expect, it } from "vitest";
import { strokeOps } from "@motionscript/core";
import { Doc, type Node, type Paint, VERB } from "../../doc";
import { drawRibbon, packSpine, printStep, type RibbonBrush, type RibbonInput } from "../brush/ribbon";
import { spines } from "../brush/spine";

const path = (points: number[], verbs: number[] = points.filter((_, i) => i % 2 === 0).map((_, i) => (i === 0 ? VERB.move : VERB.line))) =>
    ({ verbs: Uint8Array.from(verbs), points: Float32Array.from(points) });
const WAVE = path([0, 0, 40, 80, 120, -60, 200, 10], [VERB.move, VERB.cubic]);
const RED: Paint = { kind: "solid", color: [1, 0, 0, 1] };

function draw(brush: object, paint: Paint = RED, more: Partial<RibbonInput> = {}) {
    const doc = new Doc(100, 100, [0, 0, 0, 0]);
    const [stroke] = strokeOps.resolve({ weight: 20, fill: "red", brush: brush as never });
    const missing = new Set<string>();
    drawRibbon({
        doc, parent: doc.root, spines: spines(WAVE, stroke, { weight: 20 }), stroke, brush: stroke.brush as RibbonBrush, paint, weight: 20,
        seed: 700, time: 2, scale: 1, image: () => null, missing, ...more,
    });
    return { nodes: doc.root.children, missing };
}
const only = (nodes: Node[]) => {
    expect(nodes).toHaveLength(1);
    return nodes[0];
};

describe("packSpine", () => {
    it("takes 8 floats a point, a corner in its pressure's sign", () => {
        const [stroke] = strokeOps.resolve({ weight: 10, fill: "red" });
        const [spine] = spines(path([0, 0, 10, 0, 10, 10]), stroke, { weight: 10 });
        const packed = packSpine(spine);
        expect(packed.points.length).toBe(spine.points.length * 8);
        expect([...packed.points.slice(0, 8)]).toEqual([0, 0, 1, 0, 5, 5, 0, 1]);
        const corner = spine.points.findIndex((p) => p.corner);
        expect(packed.points[corner * 8 + 7]).toBe(-2);
        expect([packed.closed, packed.length]).toEqual([false, 20]);
    });

    it("carries a stylus's tilt in steps beside the pressure", () => {
        const [stroke] = strokeOps.resolve({ weight: 10, fill: "red" });
        const [spine] = spines(path([0, 0, 10, 0]), { ...stroke, tilt: [{ at: 0, value: 0 }, { at: 1, value: 1 }] }, { weight: 10 });
        const packed = packSpine(spine);
        expect(packed.points[7]).toBe(1);
        expect(packed.points[(spine.points.length - 1) * 8 + 7]).toBe(1 + 2 * 255);
    });

    it("keeps the same points of a path however much of it is drawn", () => {
        const [stroke] = strokeOps.resolve({ weight: 10, fill: "red" });
        const [whole] = spines(WAVE, stroke, { weight: 10 });
        const [part] = spines(WAVE, stroke, { weight: 10, range: { start: 0.2, end: 0.6 } });
        const inner = part.points.slice(1, -1);
        expect(inner.length).toBeGreaterThan(3);
        for (const p of inner) expect(whole.points).toContainEqual(p);
    });
});

describe("printStep", () => {
    it("is the authored spacing, or a doubling of it that looks no different", () => {
        expect(printStep(0.1, 50, 50, 1)).toEqual({ step: 5, stride: 1 });
        // Under a device px: every fourth print.
        expect(printStep(0.1, 2, 2, 1)).toEqual({ step: 0.8, stride: 4 });
        expect(printStep(0.1, 2, 2, 8)).toEqual({ step: 0.2, stride: 1 });
        // A tapered tip brings prints closer, down to a quarter.
        expect(printStep(0.1, 50, 0, 1)).toEqual({ step: 1.25, stride: 1 });
        // A share no tip needs.
        expect(printStep(0.02, 100, 100, 1)).toEqual({ step: 8, stride: 4 });
    });
});

describe("drawRibbon", () => {
    it("draws a brush as one ribbon in the stroke's paint", () => {
        const node = only(draw({ type: "bristle", count: 20 }).nodes);
        expect(node.kind).toBe("ribbon");
        expect(node.fill).toBe(RED);
        expect(node.ribbon!.brush).toMatchObject({ source: "builtin:bristle", weight: 20, seed: 700 % 512, time: 0, uniforms: { count: 20 } });
        expect(node.ribbon!.reach).toBeCloseTo(2.2);
    });

    it("hands an author's program its own seed, time, cap and uniforms", () => {
        const seen: unknown[] = [];
        const { nodes } = draw({ type: "shader", source: "fn brush(in: BrushIn) -> vec4f { return in.paint; }", uniforms: { a: 2 }, reach: 0.5 }, RED, { checkShader: (b) => seen.push(b.type) });
        expect(only(nodes).ribbon).toMatchObject({ reach: 10, brush: { seed: 700, time: 2, uniforms: { a: 2 }, textures: [] } });
        expect(seen).toEqual(["shader"]);
        expect(draw({ type: "shader", source: " " }).nodes).toHaveLength(0);
    });

    it("fades a translucent stroke as a whole", () => {
        const node = only(draw({ type: "stamp" }, { kind: "solid", color: [0, 0, 1, 0.25] }).nodes);
        expect([node.opacity, node.fill]).toEqual([0.25, { kind: "solid", color: [0, 0, 1, 1] }]);
        expect(node.ribbon!.brush).toMatchObject({ isolate: true, step: 2 });
    });

    it("masks a paint the program cannot read", () => {
        const shader: Paint = { kind: "shader", source: "fn fill(in: FillIn) -> vec4f { return vec4f(1.0); }", uniforms: {}, box: [0, 0, 1, 1], time: 0 };
        const group = only(draw({ type: "wash" }, shader).nodes);
        expect(group.mask).toBe("alpha");
        expect(group.children.map((n) => n.kind)).toEqual(["ribbon", "path"]);
        expect(group.children[1].fill).toBe(shader);
        // A gradient that fades would build up under prints, and only there.
        const fading: Paint = { kind: "linear", from: [0, 0], to: [1, 0], stops: [{ offset: 0, color: [0, 0, 0, 1] }, { offset: 1, color: [0, 0, 0, 0] }] };
        expect(only(draw({ type: "stamp" }, fading).nodes).mask).toBe("alpha");
        expect(only(draw({ type: "bristle" }, fading).nodes).kind).toBe("ribbon");
    });

    it("skips a brush whose image is not there, and says so", () => {
        const { nodes, missing } = draw({ type: "stretch", src: "a.png" });
        expect(nodes).toHaveLength(0);
        expect([...missing]).toEqual(["brush:image-not-loaded"]);
        expect(draw({ type: "stretch" }).nodes).toHaveLength(0);
        const image = { id: 3, width: 200, height: 50, source: null, mipmaps: true, version: 1 };
        const node = only(draw({ type: "pattern", src: "a.png" }, RED, { image: () => image }).nodes);
        // Its own colours need no paint.
        expect(node.fill).toBeUndefined();
        expect(node.ribbon!.brush).toMatchObject({ textures: [image], uniforms: { tile: 80 } });
    });
});
