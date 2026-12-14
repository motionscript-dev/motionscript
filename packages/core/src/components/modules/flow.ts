import type { Alignment } from "@/attributes/layout/alignment";
import type { InsetsResolved } from "@/attributes/layout/insets";
import { insetsOps } from "@/attributes/layout/insets";
import type { Size2D } from "@/attributes/layout/size";
import type { Vector2 } from "@/attributes/layout/vector2";
import type { BoxBounds } from "@/layout/bounds";
import { flowOps } from "@/layout/ops";
import type { FlowMeasure, FlowMode, FlowResolved, FlowSettings, GapSize } from "@/layout/types";
import type { Node2D } from "@/components/trees/2d/node2d";
import type { ChildView, Measurer, Piece, Placement2D, Timeline, Values } from "@/components/factory/api";
import { Types, type Attribute } from "@/components/factory/types";
import { currentPass, nodeOfView } from "@/components/factory/views";
import { STAGGER_ORDERS, staggerRanks, staggerSchedule } from "@/components/modules/stagger";
import { easeOut } from "@/tween/ease/constants";

/** The Rect layout engine: freeform, runs, wrapped runs and grids. */
export const state = {
    flow: Types.custom<FlowMode, FlowResolved>("freeform", { lerp: flowOps.lerp }),
    gap: Types.custom<GapSize>(0),
    wrap: false,
    crossGap: Types.custom<number | undefined>(undefined),
    columns: Types.number(1),
    // Typed out so the declarations name Alignment by its own module: a kit's emit reaches it through the sdk.
    align: Types.alignment as Attribute<Alignment, Vector2>,
};

export type FlowState = Values<typeof state> & {
    readonly padding: InsetsResolved;
    readonly width: import("@/attributes/layout/size").SizeInput;
    readonly height: import("@/attributes/layout/size").SizeInput;
};

const NO_CONTENT: Size2D = { width: 0, height: 0 };

/** The measure a container took, kept for its layout in the same pass (as `Node2D` keeps its own). */
const pending = new WeakMap<Node2D, FlowMeasure<Node2D>>();

function padded(s: FlowState, inset: InsetsResolved | undefined): InsetsResolved {
    const p = s.padding;
    if (!inset) return p;
    return { left: p.left + inset.left, right: p.right + inset.right, top: p.top + inset.top, bottom: p.bottom + inset.bottom };
}

/** `inset` is room the children must clear beyond `padding`: a stroke, say. */
export function measure(measurer: Measurer, s: FlowState, children: readonly ChildView<any>[], inset?: InsetsResolved): Size2D {
    const { node, scope } = currentPass();
    const padding = padded(s, inset);
    const constraints = { maxWidth: measurer.max.width, maxHeight: measurer.max.height };
    if (children.length === 0) {
        pending.delete(node);
        return flowOps.size(s, constraints, padding, NO_CONTENT);
    }
    const space = flowOps.contentBox(s, constraints, padding);
    const measured = flowOps.measure(s as FlowSettings, children.map(nodeOfView), space, scope);
    pending.set(node, measured);
    return flowOps.size(s, constraints, padding, measured.hug);
}

export function layout(box: BoxBounds, s: FlowState, children: readonly ChildView<any>[], inset?: InsetsResolved): readonly Placement2D[] {
    const { node, scope } = currentPass();
    const kept = pending.get(node);
    pending.delete(node);
    const inner = insetsOps.insetBounds(box.width, box.height, padded(s, inset));
    // Where a child that is not here yet would land: a host dropping one in asks.
    node._childSpace = { settings: { flow: s.flow, align: s.align }, inner };
    if (children.length === 0) return [];
    const measured = kept && flowOps.reusable(kept, inner)
        ? kept
        : flowOps.measure(s as FlowSettings, children.map(nodeOfView), {
            width: inner.width, height: inner.height, hugWidth: s.width === "hug", hugHeight: s.height === "hug",
        }, scope);
    // `place` answers y-up from the content box's centre; a placement is y-up from the component's.
    return flowOps.place(measured, s as FlowSettings, inner).map((b) => ({
        x: inner.x + b.x, y: b.y - inner.y, width: b.width, height: b.height,
    }));
}

/**
 * The orders children can start in. The line orders count layer order; `columns`, `diagonal` and `centre` read a
 * grid's cells; `leftToRight`, `topToBottom` and `centre` read where freeform children sit.
 */
export const CHILD_STAGGER_ORDERS = [...STAGGER_ORDERS, "columns", "diagonal", "centre", "leftToRight", "topToBottom"] as const;
export type ChildStaggerOrder = (typeof CHILD_STAGGER_ORDERS)[number];

interface ChildPose {
    readonly x: number;
    readonly y: number;
    readonly scale: number;
    readonly rotation: number;
    readonly opacity: number;
    readonly blur: number;
}

interface ChildStaggerArgs extends ChildPose {
    readonly order: ChildStaggerOrder;
    readonly seed: number;
    readonly spread: number;
}

/** Spread onto `[0, n - 1]`, so a cascade by position paces like one by layer order. */
function spreadOver(values: readonly number[]): number[] {
    const lo = Math.min(...values), hi = Math.max(...values);
    return values.map((v) => (hi > lo ? ((v - lo) / (hi - lo)) * (values.length - 1) : 0));
}

/** Where each child sits for an order that reads it: a grid's cell (column, row down), otherwise its own offset, y up. */
function childSpots(s: Pick<FlowState, "flow" | "columns">, children: readonly ChildView<any>[]): { x: number; y: number }[] {
    const flow = typeof s.flow === "string" ? s.flow : s.flow.to;
    const columns = Math.max(1, Math.round(s.columns));
    return children.map((child, i) => {
        if (flow === "grid") return { x: i % columns, y: -Math.floor(i / columns) };
        if (flow === "horizontal") return { x: i, y: 0 };
        if (flow === "vertical") return { x: 0, y: -i };
        const { x, y } = child.state as unknown as ChildPose;
        return { x, y };
    });
}

/** Each child's rank in `order`: children that start together share one. */
export function childStaggerRanks(s: Pick<FlowState, "flow" | "columns">, children: readonly ChildView<any>[], order: ChildStaggerOrder, seed = 1): number[] {
    if ((STAGGER_ORDERS as readonly string[]).includes(order)) return staggerRanks(children.length, order as (typeof STAGGER_ORDERS)[number], seed);
    const spots = childSpots(s, children);
    const grid = (typeof s.flow === "string" ? s.flow : s.flow.to) === "grid";
    switch (order) {
        case "columns": {
            const rows = Math.max(1, ...spots.map((p) => 1 - p.y));
            return spots.map((p) => p.x * rows - p.y);
        }
        case "diagonal": return grid ? spots.map((p) => p.x - p.y) : spreadOver(spots.map((p) => p.x - p.y));
        case "leftToRight": return spreadOver(spots.map((p) => p.x));
        case "topToBottom": return spreadOver(spots.map((p) => -p.y));
        default: {
            const cx = spots.reduce((sum, p) => sum + p.x, 0) / spots.length;
            const cy = spots.reduce((sum, p) => sum + p.y, 0) / spots.length;
            const far = spots.map((p) => Math.hypot(p.x - cx, p.y - cy));
            return grid ? far.map((d) => Math.round(d * 2) / 2) : spreadOver(far);
        }
    }
}

/**
 * Each child from (`entering`) or to the args' pose on the stagger schedule, eased on its own. Entering, every
 * child jumps to the pose at the start, so a held first frame shows them all away, then tweens back in its window.
 */
function childCascade(timeline: Timeline<ChildStaggerArgs, never>, s: FlowState, children: readonly ChildView<any>[], entering: boolean): Piece {
    const a = timeline.args;
    const windows = staggerSchedule(childStaggerRanks(s, children, a.order, a.seed), a.spread);
    const duration = timeline.duration;
    const pieces: Piece[] = [];
    children.forEach((child, k) => {
        const here = child.state as unknown as ChildPose;
        const { width, height } = child.size;
        const at = { x: here.x, y: here.y, scale: here.scale, rotation: here.rotation, opacity: here.opacity, blur: here.blur };
        const away = {
            x: here.x + a.x * width,
            y: here.y + a.y * height,
            scale: here.scale * a.scale,
            rotation: here.rotation + a.rotation,
            opacity: here.opacity * a.opacity,
            blur: a.blur,
        };
        const start = windows[k].start * duration, length = windows[k].length * duration;
        // A sequence hands its tween what the waits leave: here, the child's window.
        if (entering) pieces.push(timeline.sequence([child.to(away), timeline.wait(duration)]));
        pieces.push(timeline.sequence([timeline.wait(start), child.to(entering ? at : away), timeline.wait(Math.max(0, duration - start - length))]));
    });
    return timeline.together(pieces);
}

const fraction = (initial: number, min?: number, max?: number) => Types.number(initial, { unit: "%", scale: 100, min, max });

/** The args: when each child moves, then its pose away: moved by fractions of its own size (y up), scaled and faded by factors, turned by degrees, blurred by pixels. */
function childStaggerArgs(pose: Partial<ChildPose>) {
    return {
        order: Types.oneOf(CHILD_STAGGER_ORDERS),
        seed: Types.seed(1),
        spread: fraction(0.3, 0, 1),
        x: fraction(pose.x ?? 0),
        y: fraction(pose.y ?? 0),
        scale: fraction(pose.scale ?? 1, 0),
        rotation: Types.number(pose.rotation ?? 0, { unit: "°" }),
        opacity: fraction(pose.opacity ?? 1, 0, 1),
        blur: Types.number(pose.blur ?? 0, { unit: "px", min: 0 }),
    };
}

/** A laid-out node's children cascading in or out, one after another in the order its layout reads. */
export const commands = {
    /** Children arrive one after another from the pose the args give, each settling where the layout put it. */
    staggerChildrenIn: {
        args: childStaggerArgs({ y: -0.25, opacity: 0, blur: 8 }),
        entrance: true,
        easing: easeOut(),
        run: (timeline: Timeline<ChildStaggerArgs, never>, s: FlowState & { readonly children: readonly ChildView<any>[] }, children: readonly ChildView<any>[]) =>
            childCascade(timeline, s, children, true),
    },
    /** Children leave one after another for the pose the args give. */
    staggerChildrenOut: {
        args: childStaggerArgs({ y: 0.25, opacity: 0, blur: 8 }),
        easing: easeOut(),
        run: (timeline: Timeline<ChildStaggerArgs, never>, s: FlowState & { readonly children: readonly ChildView<any>[] }, children: readonly ChildView<any>[]) =>
            childCascade(timeline, s, children, false),
    },
};
