import {
    component2d,
    Graphics2D,
    Types,
    type Color,
    type Extents,
    type InsetsResolved,
    type Loader,
    type NodeOf,
    type NormalizedColor,
    type PaintProps,
    type RenderContext,
    type StrokeResolved,
    type Values,
    type Vector2,
    // Named so the emitted declaration reaches these through the sdk, not core.
    type Fill as _Fill,
    type FillResolved as _FillResolved,
    type Node2D as _Node2D,
    type Node2DProps as _Node2DProps,
    type Shadow as _Shadow,
    type ShadowResolved as _ShadowResolved,
    type Stroke as _Stroke,
    type Finish as _Finish,
    type FinishResolved as _FinishResolved,
} from "@motionscript/sdk";
import { listed, PAINT, PAINT_COMMANDS } from "../kit/component";
import {
    cartesianMap, isIdentityMatrix, lerpMatrix, lineThrough, readMatrix, resolveInterval, transformedMap, warpedMap,
    type AxisScaling, type CoordinateMap, type Interval, type Matrix2, type Warp,
} from "../kit/coords";
import { fieldParams, parseField } from "../kit/field";
import { clamp } from "../kit/geometry";
import { lerpSource, readSource, type PlotSource } from "../kit/source";
import { BACKDROP, drawSystem, plotArea, systemLayout, systemOpenPlane, systemProvides, systemSize } from "../kit/system";
import { formatTick, ticksFor, type Ticks } from "../kit/ticks";
import { along, AXIS_COLOR, drawLabels, drawn, loadFormulas, intervalEntry, type Label, withoutTips } from "../kit/furniture";

export interface Axes2dProps extends PaintProps {
    xRange?: Interval;
    yRange?: Interval;
    xStep?: number;
    yStep?: number;
    xScaling?: AxisScaling;
    yScaling?: AxisScaling;
    squareUnits?: boolean;
    ticks?: boolean;
    tickSize?: number;
    labels?: boolean;
    labelSize?: number;
    labelColor?: Color;
    fontFamily?: string;
    xLabel?: string;
    yLabel?: string;
}

/** One axis, as its furniture is drawn: its line's ends and what is marked along it. */
export interface AxisLayout {
    from: Vector2;
    to: Vector2;
    /** The pixel points that draw its line: its two ends, or more where the system's map bends it. */
    line: Vector2[];
    marks: Ticks;
    /** The value on this axis the other one crosses at, which is left unmarked. */
    crossing: number;
    /** A mark's pixel point. */
    at(value: number): Vector2;
}

/** An x and a y axis's entries, and those of the plane they span. */
export const AXES = {
    ...PAINT,
    ...BACKDROP,
    xRange: intervalEntry([-5, 5]),
    yRange: intervalEntry([-3, 3]),
    /** The spacing of each axis's ticks; zero picks a tidy one for the axis's length. */
    xStep: Types.number(0, { min: 0 }),
    yStep: Types.number(0, { min: 0 }),
    xScaling: listed(["linear", "log"], "linear", { animatable: false }),
    yScaling: listed(["linear", "log"], "linear", { animatable: false }),
    /** Give a y unit the length of an x unit: `yRange` keeps its centre and takes the span that fits. */
    squareUnits: Types.boolean(false, { animatable: false }),
    ticks: Types.boolean(true, { animatable: false }),
    tickSize: Types.number(10, { min: 0, unit: "px" }),
    labels: Types.boolean(true, { animatable: false }),
    labelSize: Types.number(18, { min: 1, unit: "px" }),
    labelColor: Types.color(AXIS_COLOR),
    fontFamily: Types.text("", { animatable: false }),
    /** A title at the positive end of each axis. */
    xLabel: Types.text("", { animatable: false }),
    yLabel: Types.text("", { animatable: false }),
    /** The line at every tick, across the plane; empty draws no grid. */
    gridStroke: Types.stroke([]),
    /** The lines between ticks. */
    minorStroke: Types.stroke([]),
    /** How many parts the space between two ticks is cut into; one draws no line between them. */
    minorDivisions: Types.number(2, { min: 1, max: 10, step: 1 }),
    /** A linear map of the plane, row by row: `[a, b, c, d]` sends `(x, y)` to `(ax + by, cx + dy)`. */
    matrix: Types.custom<Matrix2 | readonly (readonly number[])[], Matrix2>([1, 0, 0, 1], { resolve: readMatrix, lerp: lerpMatrix }),
    /**
     * Where each point of the plane is sent, two parts in x and y:
     * `(x + sin(y), y + sin(x))`. Empty leaves the plane flat.
     */
    warp: Types.custom<string | PlotSource, PlotSource>("", { resolve: readSource, lerp: lerpSource, kind: "fieldEquation" }),
    /** Leave the plane as it was, faintly, behind one that has been transformed or warped. */
    ghost: Types.boolean(true, { animatable: false }),
};

/** The axes' own commands, beside a shape's paints. */
export const AXES_COMMANDS = {
    ...PAINT_COMMANDS,
    /** Animate the window of values the axes show: a pan when a range's ends move alike, a zoom when they do not. */
    rangeTo: { args: ["xRange", "yRange"] as const },
    /** Send the plane through a matrix: a shear, a turn, a squeeze, a flip. */
    transformTo: { args: ["matrix"] as const },
    /** Bend the plane, each point travelling to where the warp sends it; an empty one flattens it again. */
    warpTo: { args: ["warp"] as const },
};

export type AxesValues = Values<typeof AXES> & { readonly padding: InsetsResolved; readonly clip: boolean };

/** What axes declare before they are laid out: their face, and MathJax for a title written as a formula. */
export function loadAxes(loader: Loader, s: AxesValues): void {
    if (s.fontFamily !== "") loader.font(s.fontFamily);
    loadFormulas(loader, [s.xLabel, s.yLabel]);
}

/** How the axes' values land on a plot area. */
export function axesMap(area: Extents, s: AxesValues): CoordinateMap {
    const xRange = resolveInterval(s.xRange, s.xScaling);
    let yRange = resolveInterval(s.yRange, s.yScaling);
    const width = area.maxX - area.minX;
    if (s.squareUnits && s.xScaling === "linear" && s.yScaling === "linear" && width > 0) {
        const span = ((xRange[1] - xRange[0]) * (area.maxY - area.minY)) / width;
        const centre = (yRange[0] + yRange[1]) / 2;
        if (span > 0) yRange = [centre - span / 2, centre + span / 2];
    }
    return cartesianMap({ xRange, yRange, area, xScaling: s.xScaling, yScaling: s.yScaling });
}

/** The two axes as laid out on `map`: where each runs, what it marks, and where the other crosses it. */
export function axesOf(map: CoordinateMap, s: AxesValues): [AxisLayout, AxisLayout] {
    const [xMin, xMax] = map.xRange;
    const [yMin, yMax] = map.yRange;
    // An axis sits on the other's zero, or on its near edge when zero is out of range or it is logarithmic.
    const crossX = s.xScaling === "log" ? xMin : clamp(0, xMin, xMax);
    const crossY = s.yScaling === "log" ? yMin : clamp(0, yMin, yMax);
    const xFrom = map.toPoint(xMin, crossY);
    const xTo = map.toPoint(xMax, crossY);
    const yFrom = map.toPoint(crossX, yMin);
    const yTo = map.toPoint(crossX, yMax);
    return [
        {
            from: xFrom,
            to: xTo,
            line: lineThrough(map, xMin, crossY, xMax, crossY),
            marks: ticksFor(map.xRange, s.xStep, Math.hypot(xTo.x - xFrom.x, xTo.y - xFrom.y), s.xScaling),
            crossing: crossX,
            at: (value) => map.toPoint(value, crossY),
        },
        {
            from: yFrom,
            to: yTo,
            line: lineThrough(map, crossX, yMin, crossX, yMax),
            marks: ticksFor(map.yRange, s.yStep, Math.hypot(yTo.x - yFrom.x, yTo.y - yFrom.y), s.yScaling),
            crossing: crossY,
            at: (value) => map.toPoint(crossX, value),
        },
    ];
}

/** What the axes draw of themselves on `map`, over what `backdrop` draws behind them (a number plane's grid). */
export function axesFurniture(
    map: CoordinateMap,
    s: AxesValues,
    backdrop: (x: AxisLayout, y: AxisLayout) => Graphics2D[] = () => [],
): Graphics2D[] {
    const stroke = s.stroke as StrokeResolved[];
    const { start, end } = s;
    const [x, y] = axesOf(map, s);
    const parts: Graphics2D[] = [...backdrop(x, y)];
    if (stroke.length === 0 && !s.labels) return parts;

    if (stroke.length > 0) {
        parts.push(
            new Graphics2D()
                .line({ points: x.line, radius: 0, start, end })
                .line({ points: y.line, radius: 0, start, end })
                .stroke(stroke),
        );
    }

    const half = s.tickSize / 2;
    const gap = half + s.labelSize * 0.35;
    const tickMarks = new Graphics2D();
    const labels: Label[] = [];
    let ticked = false;
    const mark = (axis: AxisLayout, horizontal: boolean): void => {
        for (const value of axis.marks.values) {
            if (Math.abs(value - axis.crossing) < 1e-9 * Math.max(1, Math.abs(value))) continue;
            const at = axis.at(value);
            if (!drawn(along(at, axis.from, axis.to), start, end)) continue;
            if (s.ticks && half > 0) {
                tickMarks.line({
                    points: horizontal
                        ? [{ x: at.x, y: at.y - half }, { x: at.x, y: at.y + half }]
                        : [{ x: at.x - half, y: at.y }, { x: at.x + half, y: at.y }],
                    radius: 0,
                });
                ticked = true;
            }
            if (!s.labels) continue;
            labels.push(
                horizontal
                    ? { text: formatTick(value, axis.marks.step), at: { x: at.x, y: at.y - gap - s.labelSize / 2 }, align: "center" }
                    : { text: formatTick(value, axis.marks.step), at: { x: at.x - gap, y: at.y }, align: "right" },
            );
        }
    };
    mark(x, true);
    mark(y, false);
    if (ticked && stroke.length > 0) parts.push(tickMarks.stroke(withoutTips(stroke)));

    if (s.xLabel !== "" && end >= 1) {
        labels.push({ text: s.xLabel, at: { x: x.to.x, y: x.to.y + gap + s.labelSize / 2 }, align: "right" });
    }
    if (s.yLabel !== "" && end >= 1) {
        labels.push({ text: s.yLabel, at: { x: y.to.x + gap, y: y.to.y - s.labelSize / 2 }, align: "left" });
    }
    parts.push(...drawLabels(labels, { fontSize: s.labelSize, fontFamily: s.fontFamily, color: s.labelColor as NormalizedColor }));
    return parts;
}

/** The plane's map on a plot area: the flat one, sent through its matrix and its warp. */
export function planeMap(area: Extents, s: AxesValues): CoordinateMap {
    return planeMaps(area, s).map;
}

/** The flat plane on a plot area, and the plane as its matrix and its warp have it. */
function planeMaps(area: Extents, s: AxesValues): { flat: CoordinateMap; map: CoordinateMap } {
    const flat = axesMap(area, s);
    const map = isIdentityMatrix(s.matrix) ? flat : transformedMap(flat, s.matrix);
    const { source, blend } = s.warp;
    const to = warpOf(source);
    if (!blend) return { flat, map: to ? warpedMap(map, to, source) : map };
    // Mid-warp each point is part of the way from where the old warp had it to where the new one sends it.
    const from = warpOf(blend.from);
    if (!from && !to) return { flat, map };
    const start = { x: 0, y: 0 };
    return {
        flat,
        map: warpedMap(
            map,
            (x, y, out) => {
                if (!(from ?? STAY)(x, y, start) || !(to ?? STAY)(x, y, out)) return false;
                out.x = start.x + (out.x - start.x) * blend.t;
                out.y = start.y + (out.y - start.y) * blend.t;
                return true;
            },
            `${blend.from}>${source}@${blend.t}`,
        ),
    };
}

/** Whether the plane reaches past its box: it is transformed or warped. */
export function spills(s: AxesValues): boolean {
    if (!isIdentityMatrix(s.matrix)) return true;
    const { source, blend } = s.warp;
    return warpOf(source) !== null || (blend !== undefined && warpOf(blend.from) !== null);
}

/** The grid behind the axes, with the flat plane faintly behind a transformed one. */
function grid(s: AxesValues, flat: CoordinateMap, map: CoordinateMap, x: AxisLayout, y: AxisLayout): Graphics2D[] {
    if (s.gridStroke.length === 0 && s.minorStroke.length === 0) return [];
    const parts: Graphics2D[] = [];
    if (s.ghost && flat.revision !== map.revision) {
        const [gx, gy] = axesOf(flat, s);
        parts.push(...ruled(s, flat, gx, gy, true));
    }
    parts.push(...ruled(s, map, x, y, false));
    return parts;
}

/** The grid of `map`: every line, or only the ones at a tick, in the fainter stroke, for a ghost. */
function ruled(s: AxesValues, map: CoordinateMap, x: AxisLayout, y: AxisLayout, ghost: boolean): Graphics2D[] {
    const { start, end } = s;
    const [xMin, xMax] = map.xRange;
    const [yMin, yMax] = map.yRange;
    const lines = (values: readonly number[], vertical: boolean): Graphics2D => {
        const g = new Graphics2D();
        for (const value of values) {
            g.line({
                points: vertical ? lineThrough(map, value, yMin, value, yMax) : lineThrough(map, xMin, value, xMax, value),
                radius: 0,
                start,
                end,
            });
        }
        return g;
    };
    const parts: Graphics2D[] = [];
    const minor = s.minorStroke;
    if (ghost) {
        if (minor.length === 0) return parts;
        if (x.marks.values.length > 0) parts.push(lines(x.marks.values, true).stroke(minor));
        if (y.marks.values.length > 0) parts.push(lines(y.marks.values, false).stroke(minor));
        return parts;
    }
    const divisions = Math.round(s.minorDivisions);
    if (minor.length > 0 && divisions > 1) {
        const between = (axis: AxisLayout, [min, max]: readonly [number, number]): number[] => {
            const { step, values } = axis.marks;
            if (!(step > 0) || values.length === 0) return [];
            const out: number[] = [];
            for (let base = values[0] - step; base < max; base += step) {
                for (let i = 1; i < divisions; i++) {
                    const value = base + (step * i) / divisions;
                    if (value > min && value < max) out.push(value);
                }
            }
            return out;
        };
        const xs = between(x, map.xRange);
        const ys = between(y, map.yRange);
        if (xs.length > 0) parts.push(lines(xs, true).stroke(minor));
        if (ys.length > 0) parts.push(lines(ys, false).stroke(minor));
    }
    const major = s.gridStroke;
    if (major.length > 0) {
        if (x.marks.values.length > 0) parts.push(lines(x.marks.values, true).stroke(major));
        if (y.marks.values.length > 0) parts.push(lines(y.marks.values, false).stroke(major));
    }
    return parts;
}

const STAY: Warp = (x, y, out) => {
    out.x = x;
    out.y = y;
    return true;
};

/** `source` as a warp, or `null` for text that is empty or not a field: the plane is then left as it is. */
function warpOf(source: string): Warp | null {
    const field = source.trim() === "" ? null : parseField(source, fieldParams(source));
    if (!field || field instanceof Error) return null;
    const { x, y } = field;
    return (gx, gy, out) => {
        const wx = x(gx, gy);
        const wy = y(gx, gy);
        out.x = wx;
        out.y = wy;
        return Number.isFinite(wx) && Number.isFinite(wy);
    };
}

/** What a system of axes does with its entries, whatever it starts with. */
export const AXES_SPEC = {
    load: (loader: Loader, s: AxesValues) => loadAxes(loader, s),
    draw: (ctx: RenderContext, s: AxesValues) => {
        const { flat, map } = planeMaps(plotArea(ctx.size, s.padding), s);
        drawSystem(ctx, s, map, (on) => axesFurniture(on, s, (x, y) => grid(s, flat, on, x, y)));
    },
};

/**
 * An x and a y axis, crossing at the origin while it is in range and at the
 * nearest edge otherwise, over a grid where it has a `gridStroke`. Children sit
 * in its graph coordinates, and `matrix` and `warp` move the plane with
 * everything on it.
 */
export const Axes2d = component2d({
    key: "axes2d",
    state: AXES,
    defaults: {
        stroke: { weight: 2, fill: AXIS_COLOR, align: "center", endCap: "triangle", capScale: 5 },
        // A transformed plane reaches past its box, and so does what is on it: both are kept in unless told otherwise.
        clip: (s) => spills(s),
    },
    load: AXES_SPEC.load,
    commands: AXES_COMMANDS,
    provide: (s) => systemProvides(s),
    measure: (_measurer, s) => systemSize(s),
    layout: (box, s, children) => systemLayout(box, s, children, planeMap),
    plane: (box, s) => systemOpenPlane(box, s, planeMap),
    render: AXES_SPEC.draw,
});

export type Axes2d = NodeOf<typeof Axes2d>;
