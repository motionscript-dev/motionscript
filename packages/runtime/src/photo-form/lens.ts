import type { Triple } from "../stage3d/photo-view";

/** One photo's camera at the size its pixels are read in. A pixel's middle is at `.5`. */
export interface Lens {
    width: number;
    height: number;
    eye: Triple;
    right: Triple;
    up: Triple;
    forward: Triple;
    /** In pixels. */
    focal: number;
    /** Straight ahead, in pixels. */
    cx: number;
    cy: number;
}

/** `u = (m0 x + m1 y + m2 z + m3) / w`, `v = (m4 …) / w`, `w = m8 … + m11`: the depth before the lens. */
export function matrixOf({ eye, right, up, forward, focal, cx, cy }: Lens): Float64Array {
    const m = new Float64Array(12);
    for (let i = 0; i < 3; i++) {
        m[i] = focal * right[i] + cx * forward[i];
        m[4 + i] = -focal * up[i] + cy * forward[i];
        m[8 + i] = forward[i];
        m[3] -= m[i] * eye[i];
        m[7] -= m[4 + i] * eye[i];
        m[11] -= m[8 + i] * eye[i];
    }
    return m;
}

export function resized(lens: Lens, k: number): Lens {
    return { ...lens, width: Math.round(lens.width * k), height: Math.round(lens.height * k), focal: lens.focal * k, cx: lens.cx * k, cy: lens.cy * k };
}

/** From the eye through a pixel, one unit deep. */
export function rayOf({ right, up, forward, focal, cx, cy }: Lens, x: number, y: number): [number, number, number] {
    const a = (x - cx) / focal, b = (cy - y) / focal;
    return [forward[0] + right[0] * a + up[0] * b, forward[1] + right[1] * a + up[1] * b, forward[2] + right[2] * a + up[2] * b];
}

/** Degrees between the directions in which two photos see `middle`. */
export function angleBetween(a: Lens, b: Lens, middle: Triple): number {
    const d = (l: Lens) => { const v = l.eye.map((e, i) => e - middle[i]), n = Math.hypot(...v); return v.map((x) => x / n); };
    const p = d(a), q = d(b);
    return (Math.acos(Math.min(1, p[0] * q[0] + p[1] * q[1] + p[2] * q[2])) * 180) / Math.PI;
}
