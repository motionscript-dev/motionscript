// Shape ops to PathData: each shape's geometry (./geometry) emits its outline,
// straight into PathData where it writes to a sink, else as an SVG path string
// parsed here. A plain rect or ellipse also says how the renderer can draw it
// as its own shape (`native`). Shapes are authored y-up, so their position (and
// an ellipse's angles) flip into the node's y-down space first; a shape's own
// rotation/scale then turns its outline about its (x, y) plus pivot.

import { resolvePivotPosition, resolveShapeAlignment, resolveShapePivot, stripShapeAlignmentKeys, toPathString, withTextDescriptor } from "@motionscript/core";
import type { PathCommand, PosedLetter } from "@motionscript/core";
import type { ShapeGeometry } from "./geometry/base";
import { EllipseGeometry } from "./geometry/ellipse";
import { LineGeometry } from "./geometry/line";
import { PathGeometry } from "./geometry/path";
import { PolygonGeometry, PolygramGeometry } from "./geometry/polygon";
import { RectGeometry } from "./geometry/rect";
import { type Mat, type Member, type PathData, pathBounds, type TextSpec } from "../doc";
import { trimPath } from "./path-measure";
import { parseSvgPath, pathOfCommands } from "./svg-path";

type Any = Record<string, any>;

function flipPositionY(state: Any, width: number, height: number): Any {
    const withPivotOffset = resolvePivotPosition(state as never, width, height);
    const { x, y, pivot } = resolveShapeAlignment(withPivotOffset as never, width, height);
    return { ...stripShapeAlignmentKeys(withPivotOffset as never), x, y: -y, pivot };
}

const negY = (y: number | undefined) => (y == null ? y : -y);

function transformPath(p: PathData, m: [number, number, number, number, number, number]): PathData {
    const pts = new Float32Array(p.points.length);
    for (let i = 0; i < pts.length; i += 2) {
        const x = p.points[i], y = p.points[i + 1];
        pts[i] = m[0] * x + m[2] * y + m[4];
        pts[i + 1] = m[1] * x + m[3] * y + m[5];
    }
    return { ...p, points: pts as never };
}

/** Rotate/scale about the shape's (x, y) + pivot. */
function shapeTransform(full: Any, p: PathData): PathData {
    const rotation = full.rotation ?? 0, scale = full.scale ?? 1;
    return rotation === 0 && scale === 1 ? p : transformPath(p, turnOf(full, rotation, scale));
}

function turnOf(full: Any, rotation: number, scale: number): Mat {
    const pivot = full.pivot ?? { x: 0, y: 0 };
    const px = (full.x ?? 0) + pivot.x * ((full.width ?? 0) / 2);
    const py = (full.y ?? 0) - pivot.y * ((full.height ?? 0) / 2);
    const r = (rotation * Math.PI) / 180, c = Math.cos(r) * scale, s = Math.sin(r) * scale;
    // Row-major [a b e; c d f] = column form [a, c, b, d, e, f].
    const a = c, b = -s, cc = s, d = c;
    return [a, cc, b, d, px - a * px - b * py, py - cc * px - d * py];
}

/** A text op as a doc text node: its spec and placement (shapes/text.ts). */
export interface TextOut {
    spec: TextSpec;
    transform: Mat;
    /** Box for gradient space: the declared box, or the measured block. */
    size: [number, number];
}

const ALIGN: Record<string, TextSpec["align"]> = { left: "left", right: "right", center: "center", justify: "justify", start: "left", end: "right" };

/** buildText's placement: the block laid out about the origin, drawn at
 *  (px, py) — shifted by the pivot when there is no declared box — and turned
 *  and scaled about the pivot point. */
export function textOf(state: Any, measure: (spec: TextSpec) => [number, number]): TextOut | null {
    const f = withTextDescriptor(flipPositionY(state, state.width ?? 0, state.height ?? 0) as never) as Any;
    // Text on a path follows the path verbatim in the node's space (buildText
    // returns before placement: no y flip, no x/y).
    const onPath = f.path != null ? parseSvgPath(toPathString(f.path)) : undefined;
    const autofit = f.fontSize === "autofit";
    const spec: TextSpec = {
        runs: [{
            text: f.text, family: f.fontFamily, size: autofit ? 100 : f.fontSize, weight: f.fontWeight,
            italic: f.fontStyle === "italic" || f.fontStyle === "oblique", letterSpacing: f.letterSpacing,
            decoration: f.textDecoration === "underline" ? "underline" : f.textDecoration === "line-through" ? "lineThrough" : undefined,
        }],
        align: ALIGN[f.textAlign] ?? "left",
        verticalAlign: f.verticalAlign,
        wrap: f.wrap && f.width > 0,
        width: f.width,
        height: f.height,
        lineHeight: f.lineHeight,
        fontSize: autofit ? "autofit" : undefined,
        minFontSize: f.minFontSize,
        path: onPath,
        ...(f.letters?.length && !onPath && { letters: (f.letters as PosedLetter[]).map((l) => ({ ...l, y: -l.y })) }),
    };
    if (onPath) return { spec, transform: [1, 0, 0, 1, 0, 0], size: [f.width, f.height] };
    const [lw, lh] = measure(spec);
    const pivot = resolveShapePivot(f.pivot) as { x: number; y: number };
    const declared = f.width > 0 && f.height > 0;
    const bw = declared ? f.width : lw, bh = declared ? f.height : lh;
    const px = !declared && pivot.x !== 0 ? f.x - pivot.x * (lw / 2) : f.x;
    const py = !declared && pivot.y !== 0 ? f.y + pivot.y * (lh / 2) : f.y;
    let m: Mat = [1, 0, 0, 1, px, py];
    if ((f.rotation ?? 0) !== 0 || (f.scale ?? 1) !== 1) {
        const cx = px + pivot.x * (bw / 2), cy = py - pivot.y * (bh / 2);
        const r = ((f.rotation ?? 0) * Math.PI) / 180, k = f.scale ?? 1;
        const c = Math.cos(r) * k, sn = Math.sin(r) * k;
        // T(c)·R·S·T(−c)·T(p)
        m = [c, sn, -sn, c, cx + c * (px - cx) - sn * (py - cy), cy + sn * (px - cx) + c * (py - cy)];
    }
    return { spec, transform: m, size: [bw, bh] };
}

/** What a shape op hands the paint ops. */
export interface ShapeOut {
    /** The filled outline (trimmed when the shape is). */
    fill: PathData | null;
    /** What strokes follow: the fill outline unless the shape overrides it. */
    stroke: PathData | null;
    /** The closed region aligned strokes clip against. */
    interior: PathData | null;
    /** The shape's own bounds (gradient space), l t r b. */
    bounds: [number, number, number, number] | null;
    /** Set for a text op: drawn as a text node, not a path. */
    text?: TextOut;
    /** Set for a boolean result or a cut: drawn as one compound node. */
    members?: Member[];
    /** The shape's own opacity below 1 (`ShapeState.opacity`), multiplied into its paints. */
    opacity?: number;
    /** The closed region an aligned stroke clips to when `interior` isn't it (a union's). */
    alignInterior?: Member[];
    /** Trimmed: its outline is a stretch of the shape's. */
    trimmed?: boolean;
    /** What `stroke` is a stretch of, and the fractions of its length it keeps: a profile runs the whole path, however much is drawn. Unset where `stroke` is all of it. */
    whole?: { path: PathData; start: number; end: number };
    /** The silhouette grown (or shrunk) by a shadow's spread; unset where the
     *  shape ignores spread (only rects and ellipses resize cleanly). */
    spread?: (spread: number) => PathData | null;
    /** Set where the renderer can draw the shape as its own rect or ellipse instead of a path. */
    native?: NativeShape;
}

/** A rect or ellipse as the renderer's own shape: its box in the node's y-down space, corner radii tl tr br bl. */
export interface NativeShape {
    kind: "rect" | "ellipse";
    x: number;
    y: number;
    w: number;
    h: number;
    radii: [number, number, number, number];
    /** The shape's own rotation about its pivot. */
    turn?: Mat;
}

function parse(svg: string | null | undefined, full: Any): PathData | null {
    if (!svg) return null;
    return shapeTransform(full, parseSvgPath(svg));
}

/** A shape op's outlines, each built on first read: one drawn as the renderer's own shape never needs any. */
class Outlines implements ShapeOut {
    readonly bounds: [number, number, number, number] | null;
    readonly trimmed: boolean;
    readonly native: NativeShape | undefined;
    opacity?: number;
    private readonly geo: Any;
    private readonly full: Any;
    private readonly range: { start: number; end: number } | null;
    private made: { base?: PathData | null; fill?: PathData | null; ring?: { path: PathData | null } | null; stroke?: PathData | null; interior?: PathData | null; whole?: ShapeOut["whole"] | null } = {};

    constructor(private readonly shape: ShapeGeometry<any, any>) {
        const full = (this.full = shape.fullState), geo = (this.geo = shape.geometry);
        this.range = shape.needsTrim() ? shape.getTrimRange() : null;
        const b = shape.computeBounds(geo);
        this.bounds = b ? [b.left, b.top, b.right, b.bottom] : null;
        this.trimmed = this.range !== null;
        this.native = this.range ? undefined : nativeOf(shape, full, geo);
    }

    private get base(): PathData | null {
        if (this.made.base === undefined) {
            const outline = this.shape.buildPathData(this.geo);
            this.made.base = outline && shapeTransform(this.full, outline);
        }
        return this.made.base;
    }

    private trim(p: PathData): PathData {
        return this.range ? trimPath(p, this.range.start, this.range.end) : p;
    }

    get fill(): PathData | null {
        if (this.made.fill === undefined) this.made.fill = this.base && this.trim(this.base);
        return this.made.fill;
    }

    /** A ratio-1 ellipse fills nothing; it strokes its bare outline or arc. */
    private get ring(): { path: PathData | null } | null {
        if (this.made.ring === undefined) {
            const svg = this.shape instanceof EllipseGeometry ? this.shape.ringOutline(this.geo as never) : null;
            this.made.ring = svg == null ? null : { path: parse(svg, this.full) };
        }
        return this.made.ring;
    }

    get stroke(): PathData | null {
        const own = this.ring;
        if (!own) return this.fill;
        if (this.made.stroke === undefined) this.made.stroke = own.path && this.trim(own.path);
        return this.made.stroke;
    }

    get whole(): ShapeOut["whole"] {
        if (this.made.whole === undefined) {
            const path = this.range && (this.ring ? this.ring.path : this.base);
            this.made.whole = path ? { path, start: this.range!.start, end: this.range!.end } : null;
        }
        return this.made.whole ?? undefined;
    }

    get interior(): PathData | null {
        if (this.made.interior === undefined) {
            const svg = this.shape.buildSVGAlignInterior(this.geo);
            this.made.interior = svg != null ? parse(svg, this.full) : this.range ? this.base : this.fill;
        }
        return this.made.interior;
    }

    get spread(): ShapeOut["spread"] {
        return this.shape.supportsSpread() ? (by) => parse(this.shape.buildSpreadSVGPath(this.geo, by), this.full) : undefined;
    }
}

/**
 * The shape the renderer draws itself: an unscaled rect whose corners
 * are all rounded (or square) and within half its shorter side, as the renderer
 * clamps them, or a whole ellipse with no hole.
 */
function nativeOf(shape: ShapeGeometry<any, any>, full: Any, geo: Any): NativeShape | undefined {
    if ((full.scale ?? 1) !== 1) return undefined;
    const rotation = full.rotation ?? 0;
    const turn = rotation === 0 ? undefined : turnOf(full, rotation, 1);
    if (turn && !turn.every(Number.isFinite)) return undefined;
    if (shape instanceof EllipseGeometry) {
        if (!geo.isFullShape || geo.ratio > 0) return undefined;
        const w = geo.halfWidth * 2, h = geo.halfHeight * 2;
        if (!(w > 0 && h > 0) || !Number.isFinite(w + h + geo.cx + geo.cy)) return undefined;
        return { kind: "ellipse", x: geo.cx - geo.halfWidth, y: geo.cy - geo.halfHeight, w, h, radii: [0, 0, 0, 0], turn };
    }
    if (shape instanceof RectGeometry) {
        const w = geo.right - geo.left, h = geo.bottom - geo.top;
        if (!(w > 0 && h > 0) || !Number.isFinite(w + h + geo.left + geo.top)) return undefined;
        const { tl, tr, br, bl } = geo, limit = Math.min(w, h) / 2;
        if (!roundWithin(tl, limit) || !roundWithin(tr, limit) || !roundWithin(br, limit) || !roundWithin(bl, limit)) return undefined;
        return { kind: "rect", x: geo.left, y: geo.top, w, h, radii: [tl.radius, tr.radius, br.radius, bl.radius], turn };
    }
    return undefined;
}

const roundWithin = (c: { radius: number; style: string }, limit: number) => c.radius >= 0 && c.radius <= limit && (c.radius === 0 || c.style !== "angled");

/** A path: data centred on its control-point bounds (or centerBounds), turned about the origin. */
function pathShape(authored: Any): ShapeOut {
    const listed = Array.isArray(authored.data);
    const kept = outlineOf(authored.data ?? "");
    const shape = new PathGeometry((listed ? { ...authored, ...flippedPlace(authored) } : { ...authored, y: negY(authored.y) }) as never);
    const full = shape.fullState as Any;
    const range = shape.needsTrim() ? shape.getTrimRange() : null;
    const place = `${full.centerBounds ?? ""}|${full.rotation}|${full.scale}|${full.pivot.x},${full.pivot.y}|${full.width},${full.height}`;
    const variants = kept.placed;
    let base = variants.get(place);
    if (!base) {
        const [x0, y0, x1, y1] = full.centerBounds ?? pathBounds(kept.path);
        const ox = -(x0 + (x1 - x0) / 2), oy = -(y0 + (y1 - y0) / 2);
        base = shapeTransform({ ...full, x: 0, y: 0 }, ox === 0 && oy === 0 ? kept.path : transformPath(kept.path, [1, 0, 0, 1, ox, oy]));
        keep(kept, place, base, place);
    }
    let fill = base;
    if (range) {
        const trim = `${place}|${range.start},${range.end}`;
        fill = variants.get(trim) ?? keep(kept, trim, trimPath(base, range.start, range.end), place);
    }
    return { fill, stroke: fill, interior: range ? base : fill, bounds: null, trimmed: !!range, ...(range && { whole: { path: base, start: range.start, end: range.end } }) };
}

/** An outline as it was given, y down, and as it was drawn lately (centring, turn, trim). */
interface Outline { path: PathData; placed: Map<string, PathData> }

// A path drawn again unchanged is the same `PathData`: nothing downstream measures or hashes it again. By its SVG string or a hash
// of its numbers; least recently drawn go first.
const outlines = new Map<string | number, Outline>();
let outlineFloats = 0;
const OUTLINES = 16_384;
const OUTLINE_FLOATS = 4_000_000;
/** Placements kept per outline: an animated trim makes a new one every frame. */
const PLACEMENTS = 4;

/** By the list of commands itself, where it is frozen: nothing can have changed in it. */
const heldOutlines = new WeakMap<object, Outline>();

function outlineOf(data: string | readonly PathCommand[]): Outline {
    if (typeof data === "string") return outlineAt(data) ?? newOutline(data, parseSvgPath(data));
    const held = heldOutlines.get(data);
    if (held) return held;
    const path = pathOfCommands(data) ?? parseSvgPath(toPathString(flippedCommands(data)));
    if (Object.isFrozen(data)) {
        const outline: Outline = { path, placed: new Map() };
        heldOutlines.set(data, outline);
        return outline;
    }
    const hash = hashOf(path);
    const known = outlineAt(hash);
    if (known && samePath(known.path, path)) return known;
    if (known) forget(hash, known);
    return newOutline(hash, path);
}

function outlineAt(key: string | number): Outline | undefined {
    const known = outlines.get(key);
    if (known) {
        outlines.delete(key);
        outlines.set(key, known);
    }
    return known;
}

function newOutline(key: string | number, path: PathData): Outline {
    const outline: Outline = { path, placed: new Map() };
    outlines.set(key, outline);
    outlineFloats += path.points.length;
    for (const [k, old] of outlines) {
        if (old === outline || (outlines.size <= OUTLINES && outlineFloats <= OUTLINE_FLOATS)) break;
        forget(k, old);
    }
    return outline;
}

function forget(key: string | number, outline: Outline): void {
    outlines.delete(key);
    outlineFloats -= outline.path.points.length;
}

function hashOf(p: PathData): number {
    const bits = new Uint32Array(p.points.buffer, p.points.byteOffset, p.points.length);
    let h = 0x811c9dc5, k = p.verbs.length;
    for (let i = 0; i < bits.length; i++) {
        h = Math.imul(h ^ bits[i], 0x01000193);
        k = Math.imul(k ^ (h >>> 15), 0x85ebca6b);
    }
    return (h >>> 0) * 0x100000 + ((k >>> 0) & 0xfffff);
}

function samePath(a: PathData, b: PathData): boolean {
    if (a.verbs.length !== b.verbs.length || a.points.length !== b.points.length) return false;
    for (let i = 0; i < a.verbs.length; i++) if (a.verbs[i] !== b.verbs[i]) return false;
    for (let i = 0; i < a.points.length; i++) if (a.points[i] !== b.points[i]) return false;
    return true;
}

/** Keeps `path` among a few placements, `base` before all. */
function keep(outline: Outline, key: string, path: PathData, base: string): PathData {
    const { placed } = outline;
    if (placed.size >= PLACEMENTS) {
        for (const k of placed.keys()) {
            if (k === base) continue;
            placed.delete(k);
            break;
        }
    }
    placed.set(key, path);
    return path;
}

/** A path state's placement, y down. */
const flippedPlace = (state: Any): Any => {
    const out: Any = { y: negY(state.y) };
    if (state.centerBounds) {
        const [a, b, c, d] = state.centerBounds;
        out.centerBounds = [a, -d, c, -b];
    }
    return out;
};

const flippedCommands = (data: readonly PathCommand[]): PathCommand[] => data.map((c: Any) => {
    switch (c.type) {
        case "M": case "m": case "L": case "l": case "T": case "t": case "V": case "v": return { ...c, y: -c.y };
        case "C": case "c": return { ...c, y1: -c.y1, y2: -c.y2, y: -c.y };
        case "S": case "s": return { ...c, y2: -c.y2, y: -c.y };
        case "Q": case "q": return { ...c, y1: -c.y1, y: -c.y };
        case "A": case "a": return { ...c, y: -c.y, sweep: c.sweep === 1 ? 0 : 1 };
        default: return c;
    }
}) as PathCommand[];

/** The op's paths in the node's y-down space, or null when unsupported. */
export function shapeOf(op: { kind: string; state: Any }): ShapeOut | null {
    const s = op.state;
    switch (op.kind) {
        case "rect": return new Outlines(new RectGeometry(flipPositionY(s, s.width ?? 0, s.height ?? 0)));
        case "ellipse": {
            const f = flipPositionY(s, s.width ?? 0, s.height ?? 0);
            if (s.startAngle != null) f.startAngle = -s.startAngle;
            if (s.sweep != null) f.sweep = -s.sweep;
            return new Outlines(new EllipseGeometry(f));
        }
        case "polygon": return new Outlines(new PolygonGeometry(flipPositionY(s, s.width ?? 0, s.height ?? 0)));
        case "polygram": return new Outlines(new PolygramGeometry(flipPositionY(s, s.width ?? 0, s.height ?? 0)));
        case "line": {
            const points = s.points ? s.points.map((p: { x: number; y: number }) => ({ x: p.x, y: -p.y })) : s.points;
            return new Outlines(new LineGeometry({ ...s, y: negY(s.y), points }));
        }
        case "path": return pathShape(s);
    }
    return null;
}
