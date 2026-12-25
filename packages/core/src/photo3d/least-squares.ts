/**
 * Non-linear least squares over a sum of small terms, by Levenberg and Marquardt's method. Each term reads a few of the
 * unknowns, so its slopes are taken by differences and the whole stays quick without a line of hand-written derivatives.
 */

/** A few numbers that should come out 0, from a few of the unknowns. */
export interface Term {
    /** Which unknowns it reads, by index. */
    reads: readonly number[];
    count: number;
    /** Which scale of error it belongs to: a place in {@link Sum.weights}. */
    group: number;
    /** Writes `count` numbers to `out`. False where they do not exist (a point behind the camera). */
    write(p: Float64Array, out: Float64Array): boolean;
}

export interface Sum {
    terms: readonly Term[];
    /** What each group's numbers are multiplied by. */
    weights: readonly number[];
    /** The unknowns to move; the others stay. */
    free: readonly number[];
    /** Called when a step is taken, so a turn can be folded into the orientation it is measured from. */
    settle?(p: Float64Array): void;
}

const STEP = 1e-6;
const WIDEST = 256;
const now = new Float64Array(WIDEST), ahead = new Float64Array(WIDEST), behind = new Float64Array(WIDEST);
let slopes = new Float64Array(4096);

export function costOf({ terms, weights }: Pick<Sum, "terms" | "weights">, p: Float64Array): number {
    let total = 0;
    for (const term of terms) {
        if (!term.write(p, now)) return Infinity;
        const w = weights[term.group] ** 2;
        for (let i = 0; i < term.count; i++) total += now[i] * now[i] * w;
    }
    return total;
}

/** One row an unknown the term reads and `row` knows, in {@link slopes}; `rows` says which. */
function slopesOf(term: Term, p: Float64Array, weight: number, placeOf: Int32Array, rows: number[]): boolean {
    const { reads, count } = term;
    rows.length = 0;
    if (slopes.length < reads.length * count) slopes = new Float64Array(reads.length * count * 2);
    for (const at of reads) {
        if (placeOf[at] < 0) continue;
        const value = p[at];
        p[at] = value + STEP;
        const up = term.write(p, ahead);
        p[at] = value - STEP;
        const down = term.write(p, behind);
        p[at] = value;
        if (!up || !down) return false;
        const row = rows.length * count;
        for (let i = 0; i < count; i++) slopes[row + i] = ((ahead[i] - behind[i]) / (2 * STEP)) * weight;
        rows.push(placeOf[at]);
    }
    return true;
}

export function placesOf(free: readonly number[], unknowns: number): Int32Array {
    const out = new Int32Array(unknowns).fill(-1);
    free.forEach((at, i) => { out[at] = i; });
    return out;
}

/** The normal matrix over the free unknowns, row by row, and the gradient. */
export function normalOf(sum: Sum, p: Float64Array, placeOf = placesOf(sum.free, p.length)): { matrix: Float64Array; gradient: Float64Array } | null {
    const n = sum.free.length;
    const matrix = new Float64Array(n * n), gradient = new Float64Array(n);
    const rows: number[] = [];
    for (const term of sum.terms) {
        const { count } = term, weight = sum.weights[term.group];
        if (!term.write(p, now) || !slopesOf(term, p, weight, placeOf, rows)) return null;
        for (let a = 0; a < rows.length; a++) {
            const from = a * count, row = rows[a] * n;
            let g = 0;
            for (let i = 0; i < count; i++) g += slopes[from + i] * now[i];
            gradient[rows[a]] += g * weight;
            for (let b = 0; b < rows.length; b++) {
                const with_ = b * count;
                let h = 0;
                for (let i = 0; i < count; i++) h += slopes[from + i] * slopes[with_ + i];
                matrix[row + rows[b]] += h;
            }
        }
    }
    return { matrix, gradient };
}

/** Goes downhill from `p`, which it changes. Returns the sum of squares it ends at. */
export function descend(sum: Sum, p: Float64Array, steps: number): number {
    const { free } = sum, n = free.length;
    let cost = costOf(sum, p);
    if (!Number.isFinite(cost)) return Infinity;
    const placeOf = placesOf(free, p.length);
    const trial = new Float64Array(p.length);
    let damping = 1e-3;
    for (let step = 0; step < steps; step++) {
        const normal = normalOf(sum, p, placeOf);
        if (!normal) break;
        let gain = 0;
        for (let attempt = 0; attempt < 8; attempt++) {
            const factor = factorOf(normal.matrix, n, damping);
            if (factor) {
                const move = solveWith(factor, n, normal.gradient);
                trial.set(p);
                for (let i = 0; i < n; i++) trial[free[i]] -= move[i];
                const next = costOf(sum, trial);
                if (next < cost) {
                    gain = (cost - next) / cost;
                    cost = next;
                    p.set(trial);
                    sum.settle?.(p);
                    damping = Math.max(damping / 8, 1e-9);
                    break;
                }
            }
            damping *= 8;
        }
        if (gain < 1e-6) break;
    }
    return cost;
}

/** The lower Cholesky factor of `matrix` with its diagonal raised by `damping`; `null` where that is not positive. */
function factorOf(matrix: Float64Array, n: number, damping: number): Float64Array | null {
    const l = new Float64Array(n * n);
    for (let i = 0; i < n; i++) {
        const row = i * n;
        for (let j = 0; j <= i; j++) {
            const other = j * n;
            let v = matrix[row + j];
            if (i === j) v += v * damping + 1e-10;
            for (let k = 0; k < j; k++) v -= l[row + k] * l[other + k];
            if (i !== j) l[row + j] = v / l[other + j];
            else if (v > 0) l[row + j] = Math.sqrt(v);
            else return null;
        }
    }
    return l;
}

function solveWith(l: Float64Array, n: number, right: Float64Array): Float64Array {
    const out = Float64Array.from(right);
    for (let i = 0; i < n; i++) {
        let v = out[i];
        for (let k = 0; k < i; k++) v -= l[i * n + k] * out[k];
        out[i] = v / l[i * n + i];
    }
    for (let i = n - 1; i >= 0; i--) {
        let v = out[i];
        for (let k = i + 1; k < n; k++) v -= l[k * n + i] * out[k];
        out[i] = v / l[i * n + i];
    }
    return out;
}

export interface Spread {
    /** Of the free unknowns, row by row. */
    covariance: Float64Array;
    size: number;
    placeOf: Int32Array;
}

/** How the free unknowns may be off, by the curvature where `p` is. */
export function spreadAt(sum: Sum, p: Float64Array, extra: readonly Term[] = []): Spread | null {
    const n = sum.free.length;
    const placeOf = placesOf(sum.free, p.length);
    const normal = normalOf(extra.length > 0 ? { ...sum, terms: [...sum.terms, ...extra] } : sum, p, placeOf);
    const factor = normal && factorOf(normal.matrix, n, 0);
    if (!factor) return null;
    const covariance = new Float64Array(n * n), unit = new Float64Array(n);
    for (let c = 0; c < n; c++) {
        unit.fill(0);
        unit[c] = 1;
        covariance.set(solveWith(factor, n, unit), c * n);
    }
    return { covariance, size: n, placeOf };
}

/** How much of what a term says went into the unknowns: near its `count`, nothing else checks it. */
export function leverageOf(sum: Sum, p: Float64Array, term: Term, { covariance, size, placeOf }: Spread): number {
    const rows: number[] = [], { count } = term;
    if (!slopesOf(term, p, sum.weights[term.group], placeOf, rows)) return 0;
    let total = 0;
    for (let a = 0; a < rows.length; a++) {
        for (let b = 0; b < rows.length; b++) {
            let h = 0;
            for (let i = 0; i < count; i++) h += slopes[a * count + i] * slopes[b * count + i];
            total += h * covariance[rows[a] * size + rows[b]];
        }
    }
    return total;
}

/**
 * What `terms` say against what the rest and they together settled on: their weighted numbers at `p`, and the hat matrix
 * (how each number moves with each of the measurements), row by row. From these the sum of squares without a term, or
 * with a term changed, follows without solving again, as far as things are linear.
 */
export function hatOf(sum: Sum, p: Float64Array, terms: readonly Term[], { covariance, size, placeOf }: Spread): { residual: Float64Array; hat: Float64Array; width: number } {
    const width = terms.reduce((total, term) => total + term.count, 0);
    const residual = new Float64Array(width), slope = new Float64Array(width * size), moved = new Float64Array(width * size), hat = new Float64Array(width * width);
    const rows: number[] = [];
    let at = 0;
    for (const term of terms) {
        const weight = sum.weights[term.group];
        term.write(p, now);
        for (let i = 0; i < term.count; i++) residual[at + i] = now[i] * weight;
        slopesOf(term, p, weight, placeOf, rows);
        for (let i = 0; i < term.count; i++) {
            rows.forEach((row, a) => {
                const g = slopes[a * term.count + i];
                slope[(at + i) * size + row] = g;
                for (let k = 0; k < size; k++) moved[(at + i) * size + k] += g * covariance[row * size + k];
            });
        }
        at += term.count;
    }
    for (let a = 0; a < width; a++) for (let b = 0; b < width; b++) {
        let h = 0;
        for (let k = 0; k < size; k++) h += moved[a * size + k] * slope[b * size + k];
        hat[a * width + b] = h;
    }
    return { residual, hat, width };
}

/** The standard deviation of `value`, a number made of the unknowns `reads`. */
export function deviationOf(p: Float64Array, { covariance, size, placeOf }: Spread, reads: readonly number[], value: (p: Float64Array) => number): number {
    const used = reads.filter((at) => placeOf[at] >= 0);
    const slope = used.map((at) => {
        const was = p[at];
        p[at] = was + STEP;
        const up = value(p);
        p[at] = was - STEP;
        const down = value(p);
        p[at] = was;
        return (up - down) / (2 * STEP);
    });
    let total = 0;
    used.forEach((a, i) => used.forEach((b, j) => { total += slope[i] * slope[j] * covariance[placeOf[a] * size + placeOf[b]]; }));
    return Math.sqrt(Math.max(0, total));
}
