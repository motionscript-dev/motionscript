import type { Quaternion } from "@/render3d/vector3";

export const DEG = Math.PI / 180;
export type Row = [number, number, number];
/** A camera's right, up and forward in the model's space. */
export type Axes = [Row, Row, Row];

export const dot = (a: Row, b: Row) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Row, b: Row): Row => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const minus = (a: Row, b: Row): Row => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const unit = (a: Row): Row => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
export const clamp = (v: number, low: number, high: number) => Math.min(high, Math.max(low, v));

/** `orbit` from +z towards +x, as an engine camera's; both in radians. */
export function levelAxes(orbit: number, elevation: number): Axes {
    const forward: Row = [-Math.sin(orbit) * Math.cos(elevation), -Math.sin(elevation), -Math.cos(orbit) * Math.cos(elevation)];
    const right: Row = [Math.cos(orbit), 0, -Math.sin(orbit)];
    return [right, cross(right, forward), forward];
}

/** Turned by the rotation vector `r`, given in the camera's own axes. */
export function turn(axes: Axes, r: Row): Axes {
    const angle = Math.hypot(...r);
    if (angle < 1e-15) return axes;
    const [x, y, z] = [r[0] / angle, r[1] / angle, r[2] / angle];
    const c = Math.cos(angle), s = Math.sin(angle), t = 1 - c;
    const mix = (a: number, b: number, d: number): Row => [
        a * axes[0][0] + b * axes[1][0] + d * axes[2][0],
        a * axes[0][1] + b * axes[1][1] + d * axes[2][1],
        a * axes[0][2] + b * axes[1][2] + d * axes[2][2],
    ];
    return [
        mix(c + x * x * t, z * s + x * y * t, -y * s + x * z * t),
        mix(-z * s + x * y * t, c + y * y * t, x * s + y * z * t),
        mix(y * s + x * z * t, -x * s + y * z * t, c + z * z * t),
    ];
}

/** Free of the drift many small turns leave. */
export function squared([right, up]: Axes): Axes {
    const r = unit(right);
    const lean = dot(up, r);
    const u = unit([up[0] - r[0] * lean, up[1] - r[1] * lean, up[2] - r[2] * lean]);
    return [r, u, cross(u, r)];
}

/** The axes of a camera seen by a model turned by `yaw` about y (from +z towards +x). */
export function aboutY(v: Row, yaw: number): Row {
    const c = Math.cos(yaw), s = Math.sin(yaw);
    return [v[0] * c + v[2] * s, v[1], v[2] * c - v[0] * s];
}

export const elevationOf = (axes: Axes) => -Math.asin(clamp(axes[2][1], -1, 1));
export const orbitOf = (axes: Axes) => Math.atan2(-axes[2][0], -axes[2][2]);

/** Counter-clockwise about the view direction. Straight up or down there is no horizon to be level with. */
export function rollOf([right, up]: Axes): number {
    return Math.hypot(right[1], up[1]) < 1e-6 ? 0 : Math.atan2(right[1], up[1]);
}

/** Of the one rotation between two orientations. */
export function turnBetween(a: Axes, b: Axes): number {
    return Math.acos(clamp((dot(a[0], b[0]) + dot(a[1], b[1]) + dot(a[2], b[2]) - 1) / 2, -1, 1));
}

export function quaternionOf([right, up, forward]: Axes): Quaternion {
    // A camera looks down its own -z.
    const [a, b, c] = [right, up, forward.map((v) => -v)];
    const trace = a[0] + b[1] + c[2];
    let q: [number, number, number, number];
    if (trace > 0) {
        const s = 2 * Math.sqrt(trace + 1);
        q = [(b[2] - c[1]) / s, (c[0] - a[2]) / s, (a[1] - b[0]) / s, s / 4];
    } else if (a[0] > b[1] && a[0] > c[2]) {
        const s = 2 * Math.sqrt(1 + a[0] - b[1] - c[2]);
        q = [s / 4, (b[0] + a[1]) / s, (c[0] + a[2]) / s, (b[2] - c[1]) / s];
    } else if (b[1] > c[2]) {
        const s = 2 * Math.sqrt(1 + b[1] - a[0] - c[2]);
        q = [(b[0] + a[1]) / s, s / 4, (c[1] + b[2]) / s, (c[0] - a[2]) / s];
    } else {
        const s = 2 * Math.sqrt(1 + c[2] - a[0] - b[1]);
        q = [(c[0] + a[2]) / s, (c[1] + b[2]) / s, s / 4, (a[1] - b[0]) / s];
    }
    return { x: q[0], y: q[1], z: q[2], w: q[3] };
}
