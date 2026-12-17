// The path pushed aside by smooth noise, once per pass, then outlined: a line
// drawn by a hand that wanders and presses unevenly.

import type { RoughBrushResolved } from "@motionscript/core";
import { noise } from "./noise";
import type { Spine, SpinePoint, Stretch } from "./spine";

/** Points per wobble. */
const STEPS = 10;
/** Channels one pass draws its noise from. */
const CHANNELS = 8;

/** Each spine once per pass, pushed aside. Noise follows the arc length along the whole contour, so a trim moves nothing. */
export function roughSpines(runs: readonly Stretch[], spines: readonly Spine[], brush: RoughBrushResolved, seed: number, scale: number): Spine[] {
    const step = Math.max(brush.wavelength / STEPS, 1 / scale);
    return spines.flatMap((spine, n) => Array.from({ length: brush.passes }, (_, pass) => displaced(spine, runs[n], brush, seed, pass, step)));
}

/** Noise along a contour with a wobble about `wavelength` long; round a closed one it meets itself. */
function along({ contour: { closed, length } }: Stretch, wavelength: number): (seed: number, channel: number, d: number) => number {
    if (!closed) return (seed, channel, d) => noise(seed, channel, d / wavelength);
    const period = Math.max(2, Math.round(length / wavelength));
    return (seed, channel, d) => noise(seed, channel, (d / length) * period, period);
}

function displaced(spine: Spine, run: Stretch, { amplitude, wavelength, passes }: RoughBrushResolved, seed: number, pass: number, step: number): Spine {
    const c = (run.index * passes + pass) * CHANNELS;
    const wander = along(run, wavelength * 3.1), wobble = along(run, wavelength), tremor = along(run, wavelength * 0.28), press = along(run, wavelength * 0.75);
    // Passes keep to their own side a little, so they do not cross at every wobble.
    const apart = passes > 1 ? (pass / (passes - 1) - 0.5) * 0.7 : 0;
    const heavier = passes > 1 ? 1 - 0.18 * pass : 1;
    const shift = (d: number) => amplitude * (apart + 0.35 * wander(seed, c, d) + 0.6 * wobble(seed, c + 1, d) + 0.15 * tremor(seed, c + 2, d));
    const width = (d: number) => heavier * (1 + 0.22 * press(seed, c + 3, d));

    const points = resampled(spine.points, step).map((p): SpinePoint => {
        const v = shift(p.d), w = width(p.d);
        return { ...p, x: p.x + p.ty * v, y: p.y - p.tx * v, left: p.left * w, right: p.right * w };
    });
    // Both sides of a corner go to one place.
    const meet = (a: SpinePoint, z: SpinePoint) => {
        a.x = z.x = (a.x + z.x) / 2;
        a.y = z.y = (a.y + z.y) / 2;
    };
    points.forEach((p, i) => p.corner && i > 0 && meet(points[i - 1], p));
    const last = points.length - 1;
    const turned = (a: SpinePoint, z: SpinePoint) => a.tx * z.tx + a.ty * z.ty < 0.9;
    const seam = spine.closed && !turned(points[last], points[0]);
    if (spine.closed) meet(points[last], points[0]);
    const tangents = points.map((p, i): [number, number] => {
        const before = p.corner ? p : i > 0 ? points[i - 1] : seam ? points[last - 1] : p;
        const next = i < last ? (points[i + 1].corner ? p : points[i + 1]) : seam ? points[1] : p;
        const x = next.x - before.x, y = next.y - before.y, n = Math.hypot(x, y);
        return n > 1e-9 ? [x / n, y / n] : [p.tx, p.ty];
    });
    points.forEach((p, i) => ([p.tx, p.ty] = tangents[i]));
    return { ...spine, points };
}

/** The points with more at every multiple of `step` along the contour. */
function resampled(points: readonly SpinePoint[], step: number): SpinePoint[] {
    const out: SpinePoint[] = [];
    points.forEach((z, i) => {
        const a = points[i - 1];
        if (a && !z.corner) {
            for (let k = Math.floor(a.d / step) + 1; k * step < z.d - 1e-6; k++) {
                const t = (k * step - a.d) / (z.d - a.d), mix = (p: number, q: number) => p + (q - p) * t;
                const tx = mix(a.tx, z.tx), ty = mix(a.ty, z.ty), n = Math.hypot(tx, ty) || 1;
                out.push({
                    x: mix(a.x, z.x), y: mix(a.y, z.y), tx: tx / n, ty: ty / n, d: k * step, along: mix(a.along, z.along),
                    left: mix(a.left, z.left), right: mix(a.right, z.right), pressure: mix(a.pressure, z.pressure), tilt: mix(a.tilt, z.tilt),
                });
            }
        }
        out.push(z);
    });
    return out;
}
