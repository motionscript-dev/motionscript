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
    /** 0–1: the profile's width here, over its thickest. */
    pressure: number;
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
/** Steps a profiled contour is cut into at least. */
const PROFILE_STEPS = 96;

/** The stretches of `path` (untrimmed) that `stroke` draws. */
export function spines(path: PathData, stroke: StrokeResolved, options: SpineOptions): Spine[] {
    const contours = measureContours(path);
    const total = contours.reduce((sum, c) => sum + c.length, 0);
    const from = (options.range?.start ?? 0) * total, to = (options.range?.end ?? 1) * total;
    const fit = stroke.dash?.length ? dashFit(contours, stroke.dash) : null;
    const out: Spine[] = [];
    let before = 0;
    for (const contour of contours) {
        const a = Math.max(0, from - before), z = Math.min(contour.length, to - before);
        before += contour.length;
        if (z - a <= 1e-6) continue;
        const runs: [number, number][] = fit
            ? dashRuns(contour, stroke.dash!, stroke.dashOffset ?? 0, contourDashScale(contour, stroke.dash!, fit))
                .map(([s, e]): [number, number] => [Math.max(a, s), Math.min(z, e)]).filter(([s, e]) => e - s > 1e-6)
            : [[a, z]];
        for (const [s, e] of runs) out.push(stretch(contour, s, e, stroke, options));
    }
    return out;
}

function stretch(contour: Contour, from: number, to: number, stroke: StrokeResolved, { weight, scale = 1 }: SpineOptions): Spine {
    const { length } = contour;
    const profile = stroke.profile;
    const widest = profile ? Math.max(1e-6, ...profile.map((s) => s.left + s.right)) : 1;
    const place = (d: number, ahead: boolean): SpinePoint => {
        const [x, y, tx, ty] = contour.posTan(ahead ? Math.min(length, d + 1e-3) : d);
        const along = d / length;
        const { left, right } = profile ? profileOps.at(profile, along) : { left: 0.5, right: 0.5 };
        return { x, y, tx, ty, d, along, left: left * weight, right: right * weight, pressure: Math.min(1, (left + right) / widest) };
    };
    const finest = 0.5 / Math.max(scale, 1e-3);
    const coarsest = Math.min(Math.max(finest, 12 / Math.max(scale, 1e-3)), profile ? length / PROFILE_STEPS : Infinity);
    const points: SpinePoint[] = [];
    const fill = (a: SpinePoint, z: SpinePoint) => {
        const span = z.d - a.d;
        const turns = a.tx * z.tx + a.ty * z.ty < Math.cos(TURN);
        if (span > coarsest || (turns && span > finest)) {
            const mid = place((a.d + z.d) / 2, false);
            fill(a, mid);
            fill(mid, z);
        } else points.push(z);
    };
    const stops = [from, ...contour.corners.filter((d) => d > from + 1e-6 && d < to - 1e-6), to];
    let start = place(from, from > 0);
    points.push(start);
    for (let i = 1; i < stops.length; i++) {
        fill(start, place(stops[i], false));
        if (i === stops.length - 1) break;
        start = { ...place(stops[i], true), corner: true };
        points.push(start);
    }
    const head = from <= 1e-6, tail = to >= length - 1e-6;
    return { points, closed: contour.closed && head && tail, length, head, tail };
}
