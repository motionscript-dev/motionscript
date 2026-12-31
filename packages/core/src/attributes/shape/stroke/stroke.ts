import { fillOps } from '@/attributes/shape/fill/registry';
import { FillResolved } from '../fill/union';
import { Fill } from '../fill/chain';
import { brushOps, declareBrush, type Brush, type BrushResolved } from './brush';
import type { AssetScope } from '@/assets/scope';
import { profileOps, type WidthProfile, type WidthProfileResolved } from './profile';
import type { AttributeOps } from '@/attributes/shared/operators';
import { lerpList } from '@/attributes/shared/lerp-list';
import type { WeightUnit3D } from '@/render3d/line-stroke';

/** Where the stroke sits relative to the shape's edge, in `[-1, 1]`: -1 fully inside, 0 centred (straddling), +1 fully outside; named values map to the endpoints, intermediate numbers bias partway (like Figma's stroke alignment). */
export type StrokeAlign = number | 'inside' | 'center' | 'outside';

/** Resolve a loose `align` prop to a clamped number in [-1, 1]. */
export function resolveStrokeAlign(align: StrokeAlign | undefined, fallback: number): number {
    if (align == null) return fallback;
    if (typeof align === 'number') return Math.max(-1, Math.min(1, align));
    switch (align) {
        case 'inside': return -1;
        case 'center': return 0;
        case 'outside': return 1;
    }
    return fallback;
}

export type StrokeCap = 'butt' | 'round' | 'square';

/** A shape one end of an open contour wears in place of a cap, sized by `capScale`: `arrow` is an open chevron, `triangle`/`stealth` filled heads with their tip on the path's end, `dot`/`box`/`diamond`/`bar` centred on it. */
export type StrokeMarker = 'arrow' | 'triangle' | 'stealth' | 'dot' | 'box' | 'diamond' | 'bar';

/** What one end of an open contour wears: a cap, or a marker. */
export type StrokeEnd = StrokeCap | StrokeMarker;

/** A marker's length as a multiple of the stroke's weight, where none is given. */
export const DEFAULT_CAP_SCALE = 4;

export function isStrokeMarker(end: StrokeEnd | undefined): end is StrokeMarker {
    switch (end) {
        case 'arrow':
        case 'triangle':
        case 'stealth':
        case 'dot':
        case 'box':
        case 'diamond':
        case 'bar': return true;
    }
    return false;
}

export type StrokeJoin = 'miter' | 'round' | 'bevel';

export function resolveStrokeCap(cap: StrokeCap | undefined, fallback: StrokeCap): StrokeCap {
    if (cap == null) return fallback;
    switch (cap) {
        case 'butt':
        case 'round':
        case 'square': return cap;
    }
    return fallback;
}

export function resolveStrokeEnd(end: StrokeEnd | undefined, fallback: StrokeCap): StrokeEnd {
    return isStrokeMarker(end) ? end : resolveStrokeCap(end, fallback);
}

export function resolveStrokeJoin(join: StrokeJoin | undefined, fallback: StrokeJoin): StrokeJoin {
    if (join == null) return fallback;
    switch (join) {
        case 'miter':
        case 'round':
        case 'bevel': return join;
    }
    return fallback;
}

export interface StrokeProp {
    weight?: number;
    /** What a 3D component's `weight` is counted in: `'px'` of the picture, or `'m'` of the scene, and its dashes in metres. Without one, all three are in millimetres. A 2D shape has no use for it. */
    weightUnit?: WeightUnit3D;
    /** Any loose fill: a CSS color string, fill prop object, resolved fill, or {@link FillChain}/array of layers. */
    fill?: Fill;
    /** Dash pattern. A single number `n` becomes `[n, n]`. */
    dash?: number | number[];
    dashOffset?: number;
    /** `'inside'` (-1), `'center'` (0), `'outside'` (1) or a number in [-1, 1]. Defaults to `'inside'`, so the stroke stays within the shape's measured bounds (like a CSS border). */
    align?: StrokeAlign;
    /** How the ends of each dash and of an open stroke are shaped (default `'butt'`); `startCap`/`endCap` override it at the path's two ends. */
    cap?: StrokeCap;
    /** The cap or marker at the start of each open contour, in place of `cap`. */
    startCap?: StrokeEnd;
    /** The cap or marker at the end of each open contour, in place of `cap`. */
    endCap?: StrokeEnd;
    /** A marker's length as a multiple of `weight` (default `4`) so a head keeps its proportion as the stroke thickens; on a short contour it shrinks to fit. */
    capScale?: number;
    /** How two segments meet at a corner (default `'miter'`). */
    join?: StrokeJoin;
    /** Maximum miter length to stroke width ratio before a `'miter'` join truncates to a bevel (default 4). */
    miterLimit?: number;
    /** How thick the stroke is along its path, in multiples of `weight`. Uniform when left out; `null` goes back to it. A profiled stroke is centred on its path. */
    profile?: WidthProfile | WidthProfileResolved | null;
    /** How the band is drawn. Solid when left out; `null` goes back to it. A brushed stroke is centred on its path. */
    brush?: Brush;
}

/** Fully resolved stroke: all fields normalised, defaults applied. */
export interface StrokeResolved {
    weight: number;
    /** Absent means millimetres on a 3D component. */
    weightUnit?: WeightUnit3D;
    fill: FillResolved[];
    dash?: number[];
    dashOffset: number;
    align: number;
    /** End-cap shape for dash ends, and for open strokes' ends unless overridden. */
    cap: StrokeCap;
    /** Absent means the end follows `cap`. */
    startCap?: StrokeEnd;
    endCap?: StrokeEnd;
    capScale: number;
    join: StrokeJoin;
    miterLimit: number;
    /** Absent means `weight` all the way. */
    profile?: WidthProfileResolved;
    /** Absent means a solid band. */
    brush?: BrushResolved;
    /** How far a stylus leant along the path (`at` 0–1, `value` 0 upright to 1 flat), as a drawn stroke recorded it; brushes made of prints lay them wider and fainter. */
    tilt?: readonly { at: number; value: number }[];
}

/** Accepted shapes for a node's `stroke`: a loose {@link StrokeProp}, an array of them (stacked bottom-to-top), or already-resolved values, which pass through `resolveStroke` idempotently so a read-back `stroke` can be assigned straight back. */
export type Stroke =
    | StrokeProp
    | StrokeResolved
    | (StrokeProp | StrokeResolved)[];

export function resolveStroke(prop: StrokeProp, previous?: StrokeResolved): StrokeResolved {
    let dash: number[] | undefined;
    if (prop.dash != null) {
        const raw = Array.isArray(prop.dash) ? prop.dash : [prop.dash];
        dash = raw.length === 1 ? [raw[0], raw[0]] : raw;
    } else {
        dash = previous?.dash;
    }
    const cap = resolveStrokeCap(prop.cap, previous?.cap ?? 'butt');
    const profile = prop.profile === undefined ? previous?.profile : prop.profile === null ? undefined : profileOps.resolve(prop.profile as WidthProfile);
    const brush = prop.brush === undefined ? previous?.brush : brushOps.resolve(prop.brush, previous?.brush) ?? undefined;
    // Only ever recorded on a resolved stroke (a sketch's), which passes back through here.
    const tilt = (prop as Partial<StrokeResolved>).tilt ?? previous?.tilt;
    const weightUnit = prop.weightUnit ?? previous?.weightUnit;
    return {
        weight: prop.weight ?? previous?.weight ?? 1,
        fill: prop.fill != null ? fillOps.resolve(prop.fill) : (previous?.fill ?? fillOps.resolve('transparent')),
        dash,
        dashOffset: prop.dashOffset ?? previous?.dashOffset ?? 0,
        align: resolveStrokeAlign(prop.align, previous?.align ?? -1),
        cap,
        startCap: prop.startCap != null ? resolveStrokeEnd(prop.startCap, cap) : previous?.startCap,
        endCap: prop.endCap != null ? resolveStrokeEnd(prop.endCap, cap) : previous?.endCap,
        capScale: Math.max(0, prop.capScale ?? previous?.capScale ?? DEFAULT_CAP_SCALE),
        join: resolveStrokeJoin(prop.join, previous?.join ?? 'miter'),
        miterLimit: prop.miterLimit ?? previous?.miterLimit ?? 4,
        // Left out where there is none, so a plain stroke resolves to the value it always has.
        ...(profile && { profile }),
        ...(brush && { brush }),
        ...(tilt && { tilt }),
        ...(weightUnit && { weightUnit }),
    };
}

function lerpDashArray(from: number[] | undefined, to: number[] | undefined, t: number): number[] | undefined {
    const fArray = from || [];
    const tArray = to || [];
    if (fArray.length === 0 && tArray.length === 0) return from;

    const len = Math.max(fArray.length, tArray.length);
    const result: number[] = new Array(len);
    for (let i = 0; i < len; i++) {
        // Pad shorter arrays with 0 to ensure smooth transitions.
        const fVal = fArray[i] ?? 0;
        const tVal = tArray[i] ?? 0;
        result[i] = fVal + (tVal - fVal) * t;
    }
    return result;
}

const UNIFORM = profileOps.resolve([1]);

/** One counted in millimetres, in metres. */
function inMetres(stroke: StrokeResolved): StrokeResolved {
    if (stroke.weightUnit) return stroke;
    return { ...stroke, weight: stroke.weight / 1000, weightUnit: 'm', dash: stroke.dash?.map((d) => d / 1000), dashOffset: stroke.dashOffset / 1000 };
}

function lerpStroke(from: StrokeResolved, to: StrokeResolved, t: number): StrokeResolved {
    if (from.weightUnit !== to.weightUnit) [from, to] = [inMetres(from), inMetres(to)];
    // Pixels and metres have nothing between them.
    const weightUnit = t < 0.5 ? from.weightUnit : to.weightUnit;
    const weight = from.weightUnit === to.weightUnit ? from.weight + (to.weight - from.weight) * t : t < 0.5 ? from.weight : to.weight;
    const profile = from.profile || to.profile ? profileOps.lerp(from.profile ?? UNIFORM, to.profile ?? UNIFORM, t) : undefined;
    const brush = brushOps.lerp(from.brush ?? null, to.brush ?? null, t);
    return {
        weight,
        fill: fillOps.lerp(from.fill, to.fill, t),
        dash: lerpDashArray(from.dash, to.dash, t) as number[],
        dashOffset: from.dashOffset + (to.dashOffset - from.dashOffset) * t,
        align: from.align + (to.align - from.align) * t,
        // cap/join are discrete enums — snap at the midpoint.
        cap: t < 0.5 ? from.cap : to.cap,
        startCap: t < 0.5 ? from.startCap : to.startCap,
        endCap: t < 0.5 ? from.endCap : to.endCap,
        capScale: from.capScale + (to.capScale - from.capScale) * t,
        join: t < 0.5 ? from.join : to.join,
        miterLimit: from.miterLimit + (to.miterLimit - from.miterLimit) * t,
        ...(profile && { profile }),
        ...(brush && { brush }),
        ...(weightUnit && { weightUnit }),
    };
}

/** States every image a stroke paints with: its fills and its brush's art. */
export function declareStroke(stroke: StrokeResolved, assets: AssetScope): void {
    assets.fill(stroke.fill);
    declareBrush(stroke.brush, assets);
}

/** A stroke one side lacks fades from or to clear, keeping its width. */
const vanished = (stroke: StrokeResolved): StrokeResolved => ({ ...stroke, fill: stroke.fill.map((f) => ({ ...f, opacity: 0 })) });

export const strokeOps: AttributeOps<Stroke, StrokeResolved[]> = {
    resolve: (prop, previous) => {
        if (prop == null) return [];
        const arr = Array.isArray(prop) ? prop : [prop];
        return arr.map((p, i) => resolveStroke(p as StrokeProp, previous?.[i]));
    },
    lerp: (from, to, t) => (from === to ? from : lerpList(from, to, t, lerpStroke, vanished)),
};
