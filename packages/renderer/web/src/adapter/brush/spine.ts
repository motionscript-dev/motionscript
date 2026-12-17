// A stroke's path sampled for brushes: the stretches of each contour the stroke
// draws (trim and dashes taken out), with the place along the whole contour and
// the profile's width at every point. Outlines and ribbons are built on these,
// so every brush trims, dashes and tapers alike. Local space, y down.

import { profileOps, type StrokeResolved } from "@motionscript/core";
import type { PathData } from "../../doc";
import { type Contour, contourDashScale, dashFit, dashRuns, measureContours } from "../path-measure";

export interface SpinePoint {
    x: number;
    y: number;
    /** Unit direction of travel; the left of it is (ty, -tx). */
    tx: number;
    ty: number;
    /** Arc length from the contour's start, and the share of the contour that is. */
    d: number;
    along: number;
    /** Reach either side of the path, px. */
    left: number;
    right: number;
    /** 0–1: the profile's width here, over the stroke's weight. */
    pressure: number;
    /** 0–1: how far the stylus leant here. */
    tilt: number;
    /** The direction turns sharply here: this point repeats the one before it, facing the new way. */
    corner?: true;
}

export interface Spine {
    points: SpinePoint[];
    /** The whole of a closed contour: its last point meets its first. */
    closed: boolean;
    /** Arc length of the whole contour this is a stretch of. */
    length: number;
    /** Whether the stretch starts and ends where the contour does. */
    head: boolean;
    tail: boolean;
}

export interface SpineOptions {
    /** The stroke's weight, px. */
    weight: number;
    /** What of the path is drawn, as fractions of its contours' total length. */
    range?: { start: number; end: number } | null;
    /** Device px per local px. */
    scale?: number;
}

/** The most the direction may turn between two points, radians. */
const TURN = 0.1;
/** How far a chord may stray from the band's edge, device px. */
const SAG = 0.04;

/** A stretch of one contour the stroke draws, as arc lengths. */
export interface Stretch {
    contour: Contour;
    /** The contour's place in the path. */
    index: number;
    from: number;
    to: number;
}

const measured = new WeakMap<PathData, Contour[]>();

/** The path's contours, measured once per `PathData`. */
export function contoursOf(path: PathData): Contour[] {
    let known = measured.get(path);
    if (!known) measured.set(path, (known = measureContours(path)));
    return known;
}

/** The stretches of `path` (untrimmed) that `stroke` draws: its range, less the dash gaps. */
export function stretches(path: PathData, stroke: StrokeResolved, range?: SpineOptions["range"]): Stretch[] {
    const contours = contoursOf(path);
    const total = contours.reduce((sum, c) => sum + c.length, 0);
    const start = (range?.start ?? 0) * total, end = (range?.end ?? 1) * total;
    const fit = stroke.dash?.length ? dashFit(contours, stroke.dash) : null;
    const out: Stretch[] = [];
    let before = 0;
    contours.forEach((contour, index) => {
        const a = Math.max(0, start - before), z = Math.min(contour.length, end - before);
        before += contour.length;
        if (z - a <= 1e-6) return;
        if (!fit) {
            out.push({ contour, index, from: a, to: z });
            return;
        }
        for (let [s, e] of dashRuns(contour, stroke.dash!, stroke.dashOffset ?? 0, contourDashScale(contour, stroke.dash!, fit))) {
            // A dot has no length to draw; its caps do the drawing.
            if (e - s <= DOT && stroke.cap !== "butt") [s, e] = [Math.max(0, Math.min(s, contour.length - DOT)), Math.max(0, Math.min(s, contour.length - DOT)) + DOT];
            const from = Math.max(a, s), to = Math.min(z, e);
            if (to - from > 1e-6) out.push({ contour, index, from, to });
        }
    });
    return out;
}

const DOT = 1e-3;

/** The stretches of `path` (untrimmed) that `stroke` draws, sampled. */
export function spines(path: PathData, stroke: StrokeResolved, options: SpineOptions): Spine[] {
    return stretches(path, stroke, options.range).map((s) => spineOf(s, stroke, options));
}

/** A whole contour sampled, whatever the stroke leaves out of it. */
export function wholeSpine(contour: Contour, stroke: StrokeResolved, options: SpineOptions): Spine {
    return spineOf({ contour, index: 0, from: 0, to: contour.length }, stroke, options);
}

function spineOf({ contour, from, to }: Stretch, stroke: StrokeResolved, { weight, scale = 1 }: SpineOptions): Spine {
    const { length } = contour;
    const whole = sampled(contour, stroke, weight, bucket(scale));
    const head = from <= 1e-6, tail = to >= length - 1e-6;
    let points = whole;
    if (!head || !tail) {
        const place = placer(contour, stroke, weight);
        points = [
            head ? whole[0] : place(from, true),
            ...whole.slice(after(whole, from + 1e-6), after(whole, to - 1e-6)),
            tail ? whole[whole.length - 1] : place(to, false),
        ];
    }
    return { points, closed: contour.closed && head && tail, length, head, tail };
}

/** The first point past `d`. */
function after(points: SpinePoint[], d: number): number {
    let lo = 0, hi = points.length;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (points[mid].d <= d) lo = mid + 1;
        else hi = mid;
    }
    return lo;
}

/** The scale a contour is sampled for: the next power of two, so a zoom resamples only as it passes one. */
export function bucket(scale: number): number {
    return 2 ** Math.max(-3, Math.min(4, Math.ceil(Math.log2(Math.max(scale, 1e-3)))));
}

type Place = (d: number, ahead: boolean) => SpinePoint;

// Nothing here is measured against the whole contour but its length, so a stroke being drawn keeps what it has.
function placer({ length, posTan }: Contour, { profile, tilt }: StrokeResolved, weight: number): Place {
    return (d, ahead) => {
        const [x, y, tx, ty] = posTan(ahead ? Math.min(length, d + 1e-3) : d);
        const along = d / length;
        const { left, right } = profile ? profileOps.at(profile, along) : { left: 0.5, right: 0.5 };
        return { x, y, tx, ty, d, along, left: left * weight, right: right * weight, pressure: Math.min(1, left + right), tilt: tilt ? tiltAt(tilt, along) : 0 };
    };
}

function tiltAt(stops: NonNullable<StrokeResolved["tilt"]>, along: number): number {
    if (along <= stops[0].at) return stops[0].value;
    for (let i = 1; i < stops.length; i++) {
        if (along <= stops[i].at) {
            const a = stops[i - 1], b = stops[i], span = b.at - a.at;
            return span > 0 ? a.value + (b.value - a.value) * ((along - a.at) / span) : b.value;
        }
    }
    return stops[stops.length - 1].value;
}

// Whole contours sampled, so an animated trim only cuts them.
const samples = new WeakMap<Contour, Map<string, SpinePoint[]>>();
const SAMPLES = 4;

/** A profile as a cache key. */
export function profileKey(profile: StrokeResolved["profile"]): string {
    return profile ? profile.map((s) => `${s.at},${s.left},${s.right}`).join(";") : "";
}

function sampled(contour: Contour, stroke: StrokeResolved, weight: number, scale: number): SpinePoint[] {
    let kept = samples.get(contour);
    if (!kept) samples.set(contour, (kept = new Map()));
    const key = `${weight}|${scale}|${profileKey(stroke.profile)}|${stroke.tilt?.map((s) => `${s.at},${s.value}`).join(";") ?? ""}`;
    let points = kept.get(key);
    if (points) kept.delete(key);
    else points = sample(contour, stroke, weight, scale);
    kept.set(key, points);
    if (kept.size > SAMPLES) kept.delete(kept.keys().next().value!);
    return points;
}

function sample(contour: Contour, stroke: StrokeResolved, weight: number, scale: number): SpinePoint[] {
    const { length } = contour;
    const place = placer(contour, stroke, weight);
    const finest = 0.15 / scale, coarsest = 12 / scale;
    const points: SpinePoint[] = [];
    const fill = (a: SpinePoint, z: SpinePoint) => {
        const span = z.d - a.d;
        const turn = Math.acos(Math.max(-1, Math.min(1, a.tx * z.tx + a.ty * z.ty)));
        // The edge on the outside of the bend is the longer; a chord strays from it by an eighth of span × turn.
        const strays = (span + (Math.max(a.left, a.right) * turn)) * turn * scale > 8 * SAG;
        if (span > Math.max(coarsest, finest) || (span > finest && (turn > TURN || strays))) {
            const mid = place((a.d + z.d) / 2, false);
            fill(a, mid);
            fill(mid, z);
        } else points.push(z);
    };
    const corners = contour.corners.map((d) => ({ d, corner: true }));
    // The profile's own stops are sampled, so its width between them is the straight line the band draws.
    const widths = [...(stroke.profile ?? []), ...(stroke.tilt ?? [])].map((s) => s.at * length).filter((d) => d > 0 && d < length);
    const stops = [...corners, ...[...contour.joints, ...widths].map((d) => ({ d, corner: false }))].sort((a, b) => a.d - b.d);
    let start = place(0, false);
    points.push(start);
    for (const { d, corner } of [...stops, { d: length, corner: false }]) {
        fill(start, place(d, false));
        if (d >= length) break;
        start = place(d, true);
        const last = points[points.length - 1];
        if (corner) points.push(start = { ...start, corner: true });
        else {
            // A slight turn is one point facing between its two directions.
            const x = last.tx + start.tx, y = last.ty + start.ty, n = Math.hypot(x, y) || 1;
            points[points.length - 1] = { ...last, tx: x / n, ty: y / n };
        }
    }
    return points;
}
