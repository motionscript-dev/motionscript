import type { StrokeResolved } from "@/attributes/shape/stroke/stroke";
import { resolveStroke } from "@/attributes/shape/stroke/stroke";
import type { NodeOf } from "@/components/factory/api";
import { component2d } from "@/components/factory/component2d";
import * as Flow from "@/components/modules/flow";
import * as Shapes from "@/components/modules/shapes";
import type { Size2D } from "@/attributes/layout/size";
import type { FlowProps } from "@/layout/types";
import type { Node2DProps } from "@/components/trees/2d/node2d";
import { Graphics2D, type GraphicsOp } from "@/render/graphics2d";
import { inkStroke, place, reveal, type InkPath, type Placed, type Shown, type SketchStroke } from "@/components/builtins/geometry/sketch-ink";
import * as Drawing from "@/components/builtins/geometry/sketch-state";
import type { SketchDrawingProps } from "@/components/builtins/geometry/sketch-state";

// A sketch is laid out, painted and pathed again only when its strokes, pens or size change; a frame of a still
// drawing reads all three back.
const laidCache = new WeakMap<readonly SketchStroke[], { width: number; height: number; laid: ReturnType<typeof place> }>();
const paintCache = new WeakMap<SketchStroke, { pens: Readonly<Record<string, StrokeResolved>>; ink: InkPath; paint: StrokeResolved | undefined }>();
const pathCache = new WeakMap<InkPath, { width: number; height: number; op: GraphicsOp }>();

function laidOut(strokes: readonly SketchStroke[], width: number, height: number): ReturnType<typeof place> {
    const known = laidCache.get(strokes);
    if (known && known.width === width && known.height === height) return known.laid;
    const laid = place(strokes, width, height);
    laidCache.set(strokes, { width, height, laid });
    return laid;
}

function paintOf(shown: Shown, pens: Readonly<Record<string, StrokeResolved>>): StrokeResolved | undefined {
    const { stroke, ink } = shown.item;
    const known = paintCache.get(stroke);
    if (known && known.pens === pens && known.ink === ink) return known.paint;
    const paint = inkStroke(shown, pens);
    paintCache.set(stroke, { pens, ink, paint });
    return paint;
}

function pathOf(item: Placed, size: Size2D): GraphicsOp {
    const known = pathCache.get(item.ink);
    if (known && known.width === size.width && known.height === size.height) return known.op;
    const [op] = Shapes.unitPath(size, item.ink.commands).ops();
    // Frozen, a renderer can know the path again without reading it.
    Object.freeze((op as { state: { data?: unknown } }).state.data);
    pathCache.set(item.ink, { width: size.width, height: size.height, op });
    return op;
}

/** One stroke's ops: its path, trimmed to what is shown, then its paint. */
function strokeOps(shown: Shown, paint: StrokeResolved, size: Size2D): GraphicsOp[] {
    const path = pathOf(shown.item, size);
    const state = (path as { state: object }).state;
    return [
        { ...path, state: { ...state, start: shown.start, end: shown.end } } as GraphicsOp,
        { kind: "stroke", strokes: [paint] },
    ];
}

/**
 * Strokes in order, and each run of erasers cuts what came before it: an inverted mask whose mask is that run's
 * strokes, over everything earlier, so runs with ink between them nest, the last outermost.
 */
function layers(items: readonly { shown: Shown; paint: StrokeResolved }[], size: Size2D): GraphicsOp[] {
    const erases = (i: number): boolean => items[i].shown.item.stroke.erase;
    let last = items.length - 1;
    while (last >= 0 && !erases(last)) last--;
    if (last < 0) return items.flatMap((item) => strokeOps(item.shown, item.paint, size));
    let first = last;
    while (first > 0 && erases(first - 1)) first--;
    const before = layers(items.slice(0, first), size);
    const after = items.slice(last + 1).flatMap((item) => strokeOps(item.shown, item.paint, size));
    // Nothing earlier to cut.
    if (before.length === 0) return after;
    return [
        { kind: "mask", options: { inverted: true } },
        ...items.slice(first, last + 1).flatMap((item) => strokeOps(item.shown, item.paint, size)),
        { kind: "applyMask" },
        ...before,
        { kind: "endMask" },
        ...after,
    ];
}

/** A freehand drawing: strokes, each a smooth path through its points, painted with a named pen. */
export const Sketch = component2d({
    key: "sketch",
    state: {
        ...Flow.state,
        ...Drawing.state,
    },
    commands: {
        ...Flow.commands,
        ...Drawing.commands,
    },
    load: (loader, state) => {
        loader.stroke(Object.values(state.pens));
        for (const stroke of state.strokes) {
            if (stroke.stroke) loader.stroke([resolveStroke(stroke.stroke)]);
        }
    },
    measure: (measurer, state, children) => Flow.measure(measurer, state, children),
    layout: (box, state, children) => Flow.layout(box, state, children),
    render: (ctx, state) => {
        const laid = laidOut(state.strokes, ctx.size.width, ctx.size.height);
        const items = reveal(laid, state.start, state.end, state.pace).flatMap((shown) => {
            const paint = paintOf(shown, state.pens);
            return paint ? [{ shown, paint }] : [];
        });
        ctx.draw(new Graphics2D()._withOps(layers(items, ctx.size)));
        ctx.children();
    },
});

export type Sketch = NodeOf<typeof Sketch>;

export interface SketchProps extends Node2DProps, FlowProps, SketchDrawingProps { }
