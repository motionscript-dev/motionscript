import { maskFromOutline, type SubjectMask } from "@motionscript/core";
import type { PictureSize3D } from "./camera";
import type { Region3D } from "./photo-view";

/** Parts of a photo where something else hides the subject: closed lines, or rectangles, in the photo's pixels. */
export type StageHidden3D = readonly (Region3D | readonly (readonly [number, number])[])[];

/** What a mask looks like from any pixel: how far outside it that is (below 0 inside), and which way out is. */
export interface DistanceField {
    at(x: number, y: number): number;
    /** The same between pixels, held at the picture's edge. */
    near(x: number, y: number): number;
    /** The direction in which {@link near} grows, of length 1, or 0, 0. */
    out(x: number, y: number): [number, number];
}

/** Pixels on the edge of a mask, about `most` spread along it; where the picture or what is `hidden` cuts the subject off is no edge of it. */
export function edgeOf({ width, height, data }: SubjectMask, most: number, hidden?: SubjectMask | null): [number, number][] {
    const cut = (x: number, y: number) => hidden && [-2, 0, 2].some((v) => [-2, 0, 2].some((u) => hidden.data[Math.min(height - 1, Math.max(0, y + v)) * width + Math.min(width - 1, Math.max(0, x + u))]));
    const all: [number, number][] = [];
    for (let y = 1; y < height - 1; y++) {
        for (let x = 1; x < width - 1; x++) {
            const i = y * width + x;
            if (data[i] && (!data[i - 1] || !data[i + 1] || !data[i - width] || !data[i + width]) && !cut(x, y)) all.push([x, y]);
        }
    }
    const step = Math.max(1, Math.floor(all.length / most));
    return all.filter((_, i) => i % step === 0);
}

/** By a two-pass chamfer. */
export function signedDistances({ width, height, data }: SubjectMask): DistanceField {
    const passes = (inside: boolean) => {
        const out = new Float32Array(width * height);
        for (let i = 0; i < out.length; i++) out[i] = Boolean(data[i]) === inside ? 0 : 1e6;
        const relax = (i: number, j: number, by: number) => { if (out[j] + by < out[i]) out[i] = out[j] + by; };
        for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
            const i = y * width + x;
            if (x > 0) relax(i, i - 1, 1);
            if (y > 0) { relax(i, i - width, 1); if (x > 0) relax(i, i - width - 1, Math.SQRT2); if (x < width - 1) relax(i, i - width + 1, Math.SQRT2); }
        }
        for (let y = height - 1; y >= 0; y--) for (let x = width - 1; x >= 0; x--) {
            const i = y * width + x;
            if (x < width - 1) relax(i, i + 1, 1);
            if (y < height - 1) { relax(i, i + width, 1); if (x < width - 1) relax(i, i + width + 1, Math.SQRT2); if (x > 0) relax(i, i + width - 1, Math.SQRT2); }
        }
        return out;
    };
    const outside = passes(true), inside = passes(false);
    const at = (x: number, y: number) => { const i = y * width + x; return outside[i] > 0 ? outside[i] - 0.5 : 0.5 - inside[i]; };
    const near = (x: number, y: number) => {
        const u = Math.min(width - 1.001, Math.max(0, x)), v = Math.min(height - 1.001, Math.max(0, y)), i = Math.floor(u), j = Math.floor(v), a = u - i, b = v - j;
        return (at(i, j) * (1 - a) + at(i + 1, j) * a) * (1 - b) + (at(i, j + 1) * (1 - a) + at(i + 1, j + 1) * a) * b;
    };
    return {
        at, near,
        out(x, y) {
            const dx = near(x + 2, y) - near(x - 2, y), dy = near(x, y + 2) - near(x, y - 2), long = Math.hypot(dx, dy);
            return long < 1e-6 ? [0, 0] : [dx / long, dy / long];
        },
    };
}

export function overlapOf(a: SubjectMask, b: SubjectMask, ignore?: SubjectMask | null): number {
    let both = 0, either = 0;
    for (let i = 0; i < a.data.length; i++) {
        if (ignore?.data[i]) continue;
        if (a.data[i] && b.data[i]) both++;
        if (a.data[i] || b.data[i]) either++;
    }
    return either === 0 ? 0 : both / either;
}

export function solveLinear(A: number[][], b: number[]): number[] | null {
    const n = b.length, m = A.map((row, i) => [...row, b[i]]);
    for (let i = 0; i < n; i++) {
        const pivot = m.slice(i).reduce((best, row, k) => (Math.abs(row[i]) > Math.abs(m[best][i]) ? k + i : best), i);
        if (Math.abs(m[pivot][i]) < 1e-12) return null;
        [m[i], m[pivot]] = [m[pivot], m[i]];
        for (let k = i + 1; k < n; k++) {
            const by = m[k][i] / m[i][i];
            for (let c = i; c <= n; c++) m[k][c] -= by * m[i][c];
        }
    }
    const x = new Array<number>(n).fill(0);
    for (let i = n - 1; i >= 0; i--) x[i] = (m[i][n] - m[i].slice(i + 1, n).reduce((sum, v, k) => sum + v * x[i + 1 + k], 0)) / m[i][i];
    return x;
}

/** Of the `region` of a photo of that size, drawn at `size`. */
export function hiddenAt(hidden: StageHidden3D | undefined, { width, height }: PictureSize3D, size: PictureSize3D, region: Region3D = { x: 0, y: 0, width, height }): SubjectMask | null {
    if (!hidden?.length) return null;
    const kx = size.width / region.width, ky = size.height / region.height, out: SubjectMask = { ...size, data: new Uint8Array(size.width * size.height) };
    for (const part of hidden) {
        const ring = "width" in part ? [[part.x, part.y], [part.x + part.width, part.y], [part.x + part.width, part.y + part.height], [part.x, part.y + part.height]] as const : part;
        maskFromOutline(size.width, size.height, [ring.map(([x, y]) => [(x - region.x) * kx, (y - region.y) * ky] as const)]).data.forEach((v, i) => { if (v) out.data[i] = 1; });
    }
    return out;
}
