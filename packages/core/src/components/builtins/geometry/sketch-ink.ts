import { profileOps, type WidthProfileResolved, type WidthStop } from "@/attributes/shape/stroke/profile";
import { resolveStroke, strokeOps, type StrokeProp, type StrokeResolved } from "@/attributes/shape/stroke/stroke";
import type { PathCommand } from "@/render/descriptors/path";

/** A point of a drawn stroke: `[x, y, pressure = 1, ms, tilt = 0]` in the node's unit box, as a `path`'s `data`; `tilt` is how far a stylus leant, 0 upright to 1 flat. */
export type SketchPoint = readonly [x: number, y: number, pressure?: number, ms?: number, tilt?: number];

/** A stroke drawn with the pen of that name; `stroke` is laid over the pen's own. */
export interface SketchInk {
    pen: string;
    points: readonly SketchPoint[];
    stroke?: StrokeProp;
}

/** A stroke that cuts away what was drawn before it. */
export interface SketchEraser {
    erase: true;
    /** px. Default `16`. */
    weight?: number;
    points: readonly SketchPoint[];
}

export type SketchStrokeInput = SketchInk | SketchEraser;

/** A stroke as it is read: clean points, pressure filled in, `ms` only where it was recorded. */
export interface SketchStroke {
    erase: boolean;
    pen: string;
    weight: number;
    points: readonly (readonly [x: number, y: number, pressure: number, ms?: number])[];
    /** Per point, where a stylus leant; absent where none did. */
    tilt?: readonly number[];
    stroke?: StrokeProp;
}

export type SketchPace = "length" | "recorded";

export const ERASER_WEIGHT = 16;
/** The most stops a stroke's pressure profile keeps. */
export const MAX_PROFILE_STOPS = 256;
/** How far a dropped pressure stop may sit from the line between the ones kept around it. */
const PRESSURE_TOLERANCE = 0.02;

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

// By the stroke as written (documents are never changed in place), so a drawing that gains one stroke, one being
// drawn a frame at a time, reads only that one.
const readCache = new WeakMap<object, SketchStroke | null>();

/** Reads `strokes`, skipping what is malformed: a stroke with no usable point, a pen that is no name. Never throws. */
export function resolveSketchStrokes(input: unknown): SketchStroke[] {
    if (!Array.isArray(input)) return [];
    const out: SketchStroke[] = [];
    for (const item of input as unknown[]) {
        if (typeof item !== "object" || item === null) continue;
        const known = readCache.get(item);
        if (known !== undefined) {
            if (known) out.push(known);
            continue;
        }
        const read = readStroke(item);
        readCache.set(item, read);
        if (read) out.push(read);
    }
    return out;
}

function readStroke(item: object): SketchStroke | null {
    const raw = item as Record<string, unknown>;
    const erase = raw.erase === true;
    if (!erase && typeof raw.pen !== "string") return null;
    if (!Array.isArray(raw.points)) return null;
    const points: SketchStroke["points"][number][] = [];
    const tilt: number[] = [];
    for (const p of raw.points as unknown[]) {
        if (!Array.isArray(p) || !finite(p[0]) || !finite(p[1])) continue;
        const pressure = finite(p[2]) ? Math.min(1, Math.max(0, p[2])) : 1;
        points.push(finite(p[3]) ? [p[0], p[1], pressure, p[3]] : [p[0], p[1], pressure]);
        tilt.push(finite(p[4]) ? Math.min(1, Math.max(0, p[4])) : 0);
    }
    if (points.length === 0) return null;
    const stroke = typeof raw.stroke === "object" && raw.stroke !== null && !Array.isArray(raw.stroke) ? raw.stroke as StrokeProp : undefined;
    return {
        erase, pen: erase ? "" : raw.pen as string, points,
        weight: erase ? (finite(raw.weight) && raw.weight > 0 ? raw.weight : ERASER_WEIGHT) : 0,
        ...(!erase && stroke ? { stroke } : {}),
        ...(!erase && tilt.some((t) => t > 0) ? { tilt } : {}),
    };
}

/** Reads `pens`: each is a stroke, on the centre of its path. */
export function resolveSketchPens(input: unknown): Record<string, StrokeResolved> {
    const out: Record<string, StrokeResolved> = {};
    if (typeof input !== "object" || input === null || Array.isArray(input)) return out;
    for (const [name, pen] of Object.entries(input)) {
        if (typeof pen !== "object" || pen === null || Array.isArray(pen)) continue;
        out[name] = resolveStroke({ align: 0, ...(pen as StrokeProp) });
    }
    return out;
}

/** A pen is tweened as a stroke where both sides have it; where only one does, it is that one. */
export function lerpSketchPens(from: Record<string, StrokeResolved>, to: Record<string, StrokeResolved>, t: number): Record<string, StrokeResolved> {
    const out: Record<string, StrokeResolved> = {};
    for (const name of new Set([...Object.keys(from), ...Object.keys(to)])) {
        const a = from[name], b = to[name];
        out[name] = a && b ? strokeOps.lerp([a], [b], t)[0] : (a ?? b);
    }
    return out;
}

type Pt = readonly [number, number];

/** Cubic segments of a Catmull-Rom spline through `points`, the ends held still. */
function splineSegments(points: readonly Pt[]): [Pt, Pt, Pt, Pt][] {
    const segments: [Pt, Pt, Pt, Pt][] = [];
    for (let i = 0; i + 1 < points.length; i++) {
        const p0 = points[Math.max(0, i - 1)], p1 = points[i], p2 = points[i + 1], p3 = points[Math.min(points.length - 1, i + 2)];
        segments.push([
            p1,
            [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6],
            [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6],
            p2,
        ]);
    }
    return segments;
}

const SAMPLES = 10;

function segmentLength(s: readonly [Pt, Pt, Pt, Pt], sx: number, sy: number): number {
    let length = 0;
    let px = s[0][0] * sx, py = s[0][1] * sy;
    for (let k = 1; k <= SAMPLES; k++) {
        const t = k / SAMPLES, u = 1 - t;
        const a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t;
        const x = (a * s[0][0] + b * s[1][0] + c * s[2][0] + d * s[3][0]) * sx;
        const y = (a * s[0][1] + b * s[1][1] + c * s[2][1] + d * s[3][1]) * sy;
        length += Math.hypot(x - px, y - py);
        px = x;
        py = y;
    }
    return length;
}

/** One stroke laid out: its path in the unit box, and how far along that path (px) each point is. */
export interface InkPath {
    commands: PathCommand[];
    /** Arc length (px) at each point. */
    at: number[];
    length: number;
}

const inkCache = new WeakMap<SketchStroke, { width: number; height: number; ink: InkPath }>();

/** The smooth cubic path through `stroke`'s points, and the arc length at each, in a box of `width` by `height`. A single point is a dot: a path a hair long. */
export function inkPath(stroke: SketchStroke, width: number, height: number): InkPath {
    const known = inkCache.get(stroke);
    if (known && known.width === width && known.height === height) return known.ink;
    const ink = layInk(stroke, width, height);
    inkCache.set(stroke, { width, height, ink });
    return ink;
}

function layInk(stroke: SketchStroke, width: number, height: number): InkPath {
    let pts: Pt[] = stroke.points.map((p) => [p[0], p[1]]);
    const dot = pts.length === 1;
    // A zero-length path has no direction for a cap to follow, so a dot is a hair of one.
    if (dot) pts = [pts[0], [pts[0][0] + 0.01 / Math.max(1, width), pts[0][1]]];
    const segments = splineSegments(pts);
    const commands: PathCommand[] = [{ type: "M", x: pts[0][0], y: pts[0][1] }];
    const at = [0];
    let length = 0;
    for (const s of segments) {
        commands.push({ type: "C", x1: s[1][0], y1: s[1][1], x2: s[2][0], y2: s[2][1], x: s[3][0], y: s[3][1] });
        length += segmentLength(s, width, height);
        at.push(length);
    }
    return { commands, at: dot ? [0] : at, length: dot ? 0 : length };
}

/**
 * `stops` thinned walking forward: a stop is dropped while the line from the last one kept to the next passes within
 * the tolerance of it, so what is kept of a stroke never depends on what is drawn after it.
 */
function thin(stops: { at: number; value: number }[], max: number): { at: number; value: number }[] {
    if (stops.length <= 2) return stops;
    const kept = [stops[0]];
    let anchor = 0;
    for (let i = 2; i < stops.length; i++) {
        const a = stops[anchor], b = stops[i], span = b.at - a.at;
        for (let j = anchor + 1; j < i; j++) {
            const line = span > 0 ? a.value + (b.value - a.value) * ((stops[j].at - a.at) / span) : b.value;
            if (Math.abs(line - stops[j].value) > PRESSURE_TOLERANCE) {
                kept.push(stops[i - 1]);
                anchor = i - 1;
                break;
            }
        }
    }
    kept.push(stops[stops.length - 1]);
    if (kept.length <= Math.max(2, max)) return kept;
    const stride = Math.ceil(kept.length / Math.max(2, max));
    return kept.filter((_, i) => i % stride === 0 || i === kept.length - 1);
}

function pressureAt(stops: readonly { at: number; value: number }[], at: number): number {
    if (at <= stops[0].at) return stops[0].value;
    for (let i = 1; i < stops.length; i++) {
        if (at <= stops[i].at) {
            const span = stops[i].at - stops[i - 1].at;
            return span > 0 ? stops[i - 1].value + (stops[i].value - stops[i - 1].value) * ((at - stops[i - 1].at) / span) : stops[i].value;
        }
    }
    return stops[stops.length - 1].value;
}

/** Where a stroke's stylus leant along it, thinned as its pressure is; `undefined` where it never did. */
export function tiltStops(tilt: readonly number[] | undefined, ink: InkPath): { at: number; value: number }[] | undefined {
    if (!tilt) return undefined;
    const n = tilt.length;
    return thin(tilt.map((value, i) => ({ at: ink.length > 0 && n > 1 ? Math.min(1, ink.at[i] / ink.length) : 0, value })), MAX_PROFILE_STOPS);
}

/** The width profile a stroke's pressure draws, times the pen's own: `undefined` when pressure is all `1` and the pen has none, so a plain stroke stays plain. */
export function pressureProfile(
    pressures: readonly number[], ink: InkPath, penProfile: WidthProfileResolved | undefined,
): WidthStop[] | undefined {
    const uniform = pressures.every((p) => Math.abs(p - 1) < 1e-6);
    if (uniform && !penProfile) return undefined;
    const n = pressures.length;
    const along = pressures.map((value, i) => ({ at: ink.length > 0 && n > 1 ? Math.min(1, ink.at[i] / ink.length) : 0, value }));
    const room = MAX_PROFILE_STOPS - (penProfile?.length ?? 0);
    const pressure = uniform ? [{ at: 0, value: 1 }] : thin(along, room);
    if (!penProfile) return pressure.map((s) => ({ at: s.at, width: s.value }));
    const ats = [...new Set([...pressure.map((s) => s.at), ...penProfile.map((s) => s.at)])].sort((a, b) => a - b);
    return ats.map((at) => {
        const p = pressureAt(pressure, at), reach = profileOps.at(penProfile, at);
        return { at, width: [reach.left * p, reach.right * p] as const };
    });
}

/** A stroke that is placed in the whole drawing: where its ink starts and ends, in px or in recorded ms. */
export interface Placed {
    stroke: SketchStroke;
    ink: InkPath;
    from: number;
    to: number;
    /** Recorded ms at each point. */
    ms: number[];
}

/** Recorded pace for what was not recorded: px a ms, the rest between strokes, the least a dot lasts. */
const DRAW_SPEED = 0.5, REST = 250, DOT_MS = 50;

/** Lays the strokes end to end, by ink length (px) and by recorded time (ms, each stroke from its own first point; strokes without a clock continue from where the one before ended). */
export function place(strokes: readonly SketchStroke[], width: number, height: number): { placed: Placed[]; length: number; t0: number; t1: number } {
    const placed: Placed[] = [];
    let length = 0, clock = 0, t0 = Infinity, t1 = -Infinity;
    for (const stroke of strokes) {
        const ink = inkPath(stroke, width, height);
        const own = Math.max(ink.length, 1);
        const recorded = stroke.points.every((p) => p[3] !== undefined);
        let ms: number[];
        if (recorded) {
            let last = -Infinity;
            ms = stroke.points.map((p) => (last = Math.max(last, p[3]!)));
        } else {
            const start = placed.length === 0 ? 0 : clock + REST;
            const span = Math.max(ink.length / DRAW_SPEED, DOT_MS);
            ms = stroke.points.map((_, i) => start + (ink.length > 0 ? (ink.at[i] ?? 0) / DRAW_SPEED : 0));
            ms[ms.length - 1] = Math.max(ms[ms.length - 1], start + span);
        }
        clock = ms[ms.length - 1];
        t0 = Math.min(t0, ms[0]);
        t1 = Math.max(t1, ms[ms.length - 1]);
        placed.push({ stroke, ink, from: length, to: length + own, ms });
        length += own;
    }
    return { placed, length, t0, t1 };
}

/** Where along a stroke (0–1 of its arc) a recorded time falls. */
function arcAt(item: Placed, time: number): number {
    const { ms, ink } = item;
    if (ink.length <= 0 || ms.length < 2) return time >= ms[0] ? 1 : 0;
    if (time <= ms[0]) return 0;
    for (let i = 1; i < ms.length; i++) {
        if (time <= ms[i]) {
            const span = ms[i] - ms[i - 1];
            const into = span > 0 ? (time - ms[i - 1]) / span : 1;
            return (ink.at[i - 1] + (ink.at[i] - ink.at[i - 1]) * into) / ink.length;
        }
    }
    return 1;
}

export interface Shown {
    item: Placed;
    /** The part of the stroke's own path drawn, 0–1: the shape's `start` and `end`. */
    start: number;
    end: number;
}

/** What `start`..`end` (0–1 of the whole drawing) reveals of each stroke, by ink length or by recorded time. */
export function reveal(laid: ReturnType<typeof place>, start: number, end: number, pace: SketchPace): Shown[] {
    const a = Math.min(1, Math.max(0, start)), b = Math.min(1, Math.max(0, end));
    const shown: Shown[] = [];
    if (!(b > a)) return shown;
    for (const item of laid.placed) {
        if (pace === "recorded") {
            const span = laid.t1 - laid.t0;
            const ws = laid.t0 + a * span, we = laid.t0 + b * span;
            const first = item.ms[0], last = item.ms[item.ms.length - 1];
            if (item.ink.length <= 0) {
                if (first >= ws && first <= we) shown.push({ item, start: 0, end: 1 });
                continue;
            }
            if (we <= first || ws >= last) continue;
            shown.push({ item, start: arcAt(item, Math.max(ws, first)), end: arcAt(item, Math.min(we, last)) });
        } else {
            const ws = a * laid.length, we = b * laid.length;
            if (we <= item.from || ws >= item.to) continue;
            if (item.ink.length <= 0) {
                shown.push({ item, start: 0, end: 1 });
                continue;
            }
            const own = item.to - item.from;
            shown.push({ item, start: Math.max(0, (ws - item.from) / own), end: Math.min(1, (we - item.from) / own) });
        }
    }
    return shown.filter((s) => s.end > s.start || s.item.ink.length <= 0);
}

/** The stroke a drawn stroke is painted with: its pen, its own `stroke` over that, its pressure. `undefined` where its pen is not there. */
export function inkStroke(shown: Shown, pens: Readonly<Record<string, StrokeResolved>>): StrokeResolved | undefined {
    const { stroke, ink } = shown.item;
    if (stroke.erase) {
        const base = resolveStroke({ weight: stroke.weight, fill: "#ffffff", cap: "round", join: "round", align: 0 });
        const profile = pressureProfile(stroke.points.map((p) => p[2]), ink, undefined);
        return profile ? resolveStroke({ profile }, base) : base;
    }
    const pen = pens[stroke.pen];
    if (!pen) return undefined;
    const base = stroke.stroke ? resolveStroke(stroke.stroke, pen) : pen;
    const profile = pressureProfile(stroke.points.map((p) => p[2]), ink, base.profile);
    const lone = stroke.points.length === 1 && base.cap === "butt";
    const tilt = tiltStops(stroke.tilt, ink);
    const drawn = !profile && !lone ? base : resolveStroke({ ...(profile ? { profile } : {}), ...(lone ? { cap: "round" as const } : {}) }, base);
    return tilt ? { ...drawn, tilt } : drawn;
}
