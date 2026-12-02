import type { AttributeOps } from '@/attributes/shared/operators';

/** One point of a {@link WidthProfile}: how far along the path (0–1), and how thick, as a multiple of the stroke's weight. A pair is the reach to the left and right of the path in the direction of travel, so `[0.5, 0.5]` is a width of `1`. */
export interface WidthStop {
    at: number;
    width: number | readonly [left: number, right: number];
}

/** A profile by name: thin at both ends, the start, or the end, or swelling to its middle. */
export type WidthPreset = 'taper' | 'taperIn' | 'taperOut' | 'leaf';

/** How thick a stroke is along its path, in multiples of `weight`: a preset, widths spaced evenly from start to end, or {@link WidthStop}s. Between stops the width eases without overshooting. Each contour runs the whole profile. */
export type WidthProfile = WidthPreset | readonly number[] | readonly WidthStop[];

/** A normalised stop: the reach to either side of the path, in multiples of `weight`. */
export interface WidthStopResolved {
    at: number;
    left: number;
    right: number;
}

/** Stops in ascending `at`, at least one. */
export type WidthProfileResolved = readonly WidthStopResolved[];

const PRESETS: Record<WidthPreset, readonly number[]> = {
    taper: [0, 0.62, 0.9, 1, 1, 1, 0.9, 0.62, 0],
    taperIn: [0, 0.62, 0.9, 1, 1, 1, 1, 1, 1],
    taperOut: [1, 1, 1, 1, 1, 1, 0.9, 0.62, 0],
    leaf: [0, 0.38, 0.71, 0.92, 1, 0.92, 0.71, 0.38, 0],
};

function reach(value: number): number {
    return Number.isFinite(value) ? Math.max(0, value) : 0;
}

/** Where `at` falls between the stops, as the stop before it and the share of the gap covered; clamped to the ends. */
function locate(stops: WidthProfileResolved, at: number): [index: number, t: number] {
    const last = stops.length - 1;
    if (last <= 0 || at <= stops[0].at) return [0, 0];
    if (at >= stops[last].at) return [last, 0];
    let i = 0;
    while (stops[i + 1].at < at) i++;
    const gap = stops[i + 1].at - stops[i].at;
    return [i, gap > 0 ? (at - stops[i].at) / gap : 1];
}

/** The slope at stop `i` of a monotone cubic (Fritsch–Carlson), so a width never overshoots its stops or dips below zero. */
function slope(stops: WidthProfileResolved, i: number, side: 'left' | 'right'): number {
    if (i === 0 || i === stops.length - 1) return 0;
    const a = stops[i - 1], b = stops[i], c = stops[i + 1];
    const h0 = b.at - a.at, h1 = c.at - b.at;
    if (h0 <= 0 || h1 <= 0) return 0;
    const d0 = (b[side] - a[side]) / h0, d1 = (c[side] - b[side]) / h1;
    if (d0 * d1 <= 0) return 0;
    const w0 = 2 * h1 + h0, w1 = h1 + 2 * h0;
    return (w0 + w1) / (w0 / d0 + w1 / d1);
}

function endSlope(stops: WidthProfileResolved, i: number, side: 'left' | 'right'): number {
    const last = stops.length - 1;
    if (i > 0 && i < last) return slope(stops, i, side);
    const j = i === 0 ? 0 : last - 1;
    const h = stops[j + 1].at - stops[j].at;
    return h > 0 ? (stops[j + 1][side] - stops[j][side]) / h : 0;
}

function sideAt(stops: WidthProfileResolved, i: number, t: number, side: 'left' | 'right'): number {
    const a = stops[i], b = stops[Math.min(i + 1, stops.length - 1)];
    const h = b.at - a.at;
    if (h <= 0 || t <= 0) return a[side];
    const t2 = t * t, t3 = t2 * t;
    const m0 = endSlope(stops, i, side) * h, m1 = endSlope(stops, i + 1, side) * h;
    return Math.max(0, (2 * t3 - 3 * t2 + 1) * a[side] + (t3 - 2 * t2 + t) * m0 + (3 * t2 - 2 * t3) * b[side] + (t3 - t2) * m1);
}

function same(a: WidthProfileResolved, b: WidthProfileResolved): boolean {
    return a === b || (a.length === b.length && a.every((s, i) => s.at === b[i].at && s.left === b[i].left && s.right === b[i].right));
}

/** The profile attribute: resolve and tween a {@link WidthProfile}, and read it at a place along the path. */
export interface ProfileOps extends AttributeOps<WidthProfile, WidthProfileResolved> {
    /** The reach to the left and right at `at` (0–1), in multiples of `weight`. */
    at(profile: WidthProfileResolved, at: number): { left: number; right: number };
    /** The thickest the profile gets, in multiples of `weight`. */
    max(profile: WidthProfileResolved): number;
    equals(a: WidthProfileResolved, b: WidthProfileResolved): boolean;
}

const UNIFORM: WidthProfileResolved = [{ at: 0, left: 0.5, right: 0.5 }];

export const profileOps: ProfileOps = {
    resolve: (prop) => {
        const source = typeof prop === 'string' ? PRESETS[prop] : prop;
        if (!source || source.length === 0) return UNIFORM;
        const last = source.length - 1;
        return source
            .map((stop, i): WidthStopResolved => {
                if (typeof stop === 'number') return { at: last === 0 ? 0 : i / last, left: reach(stop) / 2, right: reach(stop) / 2 };
                // A resolved stop read back off a node.
                if ('left' in stop) return stop as unknown as WidthStopResolved;
                const at = Math.min(1, Math.max(0, stop.at));
                if (typeof stop.width === 'number') return { at, left: reach(stop.width) / 2, right: reach(stop.width) / 2 };
                return { at, left: reach(stop.width[0]), right: reach(stop.width[1]) };
            })
            .sort((a, b) => a.at - b.at);
    },
    lerp: (from, to, t) => {
        if (same(from, to)) return to;
        // Every place either profile states a width, read off both.
        const ats = [...new Set([...from, ...to].map((stop) => stop.at))].sort((a, b) => a - b);
        return ats.map((at) => {
            const a = profileOps.at(from, at), b = profileOps.at(to, at);
            return { at, left: a.left + (b.left - a.left) * t, right: a.right + (b.right - a.right) * t };
        });
    },
    at: (profile, at) => {
        const [i, t] = locate(profile, at);
        return { left: sideAt(profile, i, t, 'left'), right: sideAt(profile, i, t, 'right') };
    },
    max: (profile) => profile.reduce((most, stop) => Math.max(most, stop.left + stop.right, stop.left * 2, stop.right * 2), 0),
    equals: same,
};
