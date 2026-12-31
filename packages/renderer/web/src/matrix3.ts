// The matrices of a movement on the screen: a way travelled in one frame, taken a part of the way.

/** Nine numbers, row by row. */
export type Matrix = readonly number[];

export const UNIT: Matrix = [1, 0, 0, 0, 1, 0, 0, 0, 1];

/** `a` after `b`. */
export const times = (a: Matrix, b: Matrix): Matrix => a.map((_, i) => a[i - (i % 3)] * b[i % 3] + a[i - (i % 3) + 1] * b[(i % 3) + 3] + a[i - (i % 3) + 2] * b[(i % 3) + 6]);
export const plus = (a: Matrix, b: Matrix, s = 1): Matrix => a.map((v, i) => v + b[i] * s);
export const scaled = (a: Matrix, s: number): Matrix => a.map((v) => v * s);
const size = (a: Matrix) => Math.max(...a.map(Math.abs));

const determinant = ([a, b, c, d, e, f, g, h, i]: Matrix) => a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);

export function inverse(m: Matrix): Matrix | null {
    const [a, b, c, d, e, f, g, h, i] = m, det = determinant(m);
    if (!det || !Number.isFinite(det)) return null;
    return [
        e * i - f * h, c * h - b * i, b * f - c * e,
        f * g - d * i, a * i - c * g, c * d - a * f,
        d * h - e * g, b * g - a * h, a * e - b * d,
    ].map((v) => v / det);
}

/** Where `m` takes a point, or null where that is behind the eye. */
export function applied(m: Matrix, x: number, y: number): [number, number] | null {
    const w = m[6] * x + m[7] * y + m[8];
    return w > 1e-6 ? [(m[0] * x + m[1] * y + m[2]) / w, (m[3] * x + m[4] * y + m[5]) / w] : null;
}

/** e^m. */
export function exponential(m: Matrix): Matrix {
    const halvings = Math.max(0, Math.ceil(Math.log2(size(m) * 8 || 1)));
    const x = scaled(m, 1 / 2 ** halvings);
    let term: Matrix = UNIT, sum: Matrix = UNIT;
    for (let n = 1; n <= 8; n++) sum = plus(sum, (term = scaled(times(term, x), 1 / n)));
    for (let n = 0; n < halvings; n++) sum = times(sum, sum);
    return sum;
}

/** The velocity that comes to `m` in one frame, or null where none does by the short way (a mirror, say). */
export function logarithm(m: Matrix): Matrix | null {
    const det = determinant(m);
    if (!(det > 0)) return null;
    // A homography is one up to a factor, and one of determinant 1 has a root; an affine one keeps its last row.
    let root = m[6] === 0 && m[7] === 0 ? scaled(m, 1 / m[8]) : scaled(m, 1 / Math.cbrt(det)), roots = 0;
    while (size(plus(root, UNIT, -1)) > 0.05) {
        if (++roots > 24) return null;
        // Denman and Beavers' iteration for the square root.
        let y = root, z: Matrix = UNIT;
        for (let n = 0; n < 32; n++) {
            const yi = inverse(y), zi = inverse(z);
            if (!yi || !zi) return null;
            const next = scaled(plus(y, zi), 0.5);
            z = scaled(plus(z, yi), 0.5);
            const settled = size(plus(next, y, -1)) <= 1e-13 * size(next);
            y = next;
            if (settled) break;
        }
        if (!y.every(Number.isFinite) || size(plus(times(y, y), root, -1)) > 1e-6 * Math.max(1, size(root))) return null;
        root = y;
    }
    const x = plus(root, UNIT, -1);
    let term = x, sum = x;
    for (let n = 2; n <= 12; n++) {
        term = times(term, x);
        sum = plus(sum, term, (n % 2 ? 1 : -1) / n);
    }
    return scaled(sum, 2 ** roots);
}
