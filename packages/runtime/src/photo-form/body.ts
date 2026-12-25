import type { DepthMap } from "./depths";
import { edgeDistances, spans, type Outline } from "./hull";
import { matrixOf, rayOf } from "./lens";
import { softened, surfaceOf, type Volume } from "./volume";
import type { Mesh } from "./mesh";
import { signedDistances } from "../stage3d/mask-geometry";

/** 1 where the subject is, but for the lines along which something of it stands before the rest by `gap`. */
function parted({ inside: { width, height, data } }: Outline, { depth }: DepthMap, sure: Float32Array, gap: number): Uint8Array {
    const out = Uint8Array.from(data, (v) => (v > 0.5 ? 1 : 0)), far = 3;
    // The median of what is sure around each pixel, so that a few wrong ones draw no line.
    const calm = new Float32Array(depth.length), near: number[] = [];
    for (let y = 2; y < height - 2; y++) for (let x = 2; x < width - 2; x++) {
        const i = y * width + x;
        near.length = 0;
        for (let b = -2; b <= 2; b++) for (let a = -2; a <= 2; a++) { const q = i + b * width + a; if (sure[q] > 0.3) near.push(depth[q]); }
        if (near.length >= 8) calm[i] = near.sort((p, q) => p - q)[near.length >> 1];
    }
    for (let y = far; y < height - far; y++) for (let x = far; x < width - far; x++) {
        const i = y * width + x;
        for (const step of [1, width]) { const a = calm[i - step * far], b = calm[i + step * far]; if (a > 0 && b > 0 && Math.abs(a - b) > gap) out[i] = 0; }
    }
    return out;
}

/**
 * As deep as wide: a ball in every place where the outline is locally widest, its front on the depth found there, or in
 * the middle of what the outlines leave. A limb becomes round, a trunk a barrel.
 */
export function rounded(outlines: readonly Outline[], maps: readonly DepthMap[] | null, sure: readonly Float32Array[] | null, hull: Volume): Volume {
    const out: Volume = { ...hull, data: new Float32Array(hull.data.length) }, { cell, origin, nx, ny, nz } = hull;
    outlines.forEach((outline, v) => {
        const { lens, inside: { width, height, data } } = outline, distance = maps && sure ? signedDistances({ width, height, data: parted(outline, maps[v], sure[v], 9 * cell) }) : edgeDistances(outline), { from, to } = spans(hull, lens), wide = new Float32Array(width * height);
        for (let i = 0; i < wide.length; i++) if (data[i] > 0.5) wide[i] = -distance.at(i % width, Math.floor(i / width));
        for (let y = 1; y < height - 1; y++) for (let x = 1; x < width - 1; x++) {
            const i = y * width + x, r = wide[i];
            if (r < 1.5 || from[i] === Infinity || wide[i - 1] > r || wide[i + 1] > r || wide[i - width] > r || wide[i + width] > r) continue;
            const near = Math.max(1, Math.round(r * 0.45)), found: number[] = [], skip = Math.max(1, Math.floor(near / 5));
            if (maps && sure) for (let b = -near; b <= near; b += skip) for (let a = -near; a <= near; a += skip) {
                const q = Math.min(height - 1, Math.max(0, y + b)) * width + Math.min(width - 1, Math.max(0, x + a));
                if (sure[v][q] > 0.3) found.push(maps[v].depth[q]);
            }
            const enough = found.length > 0.25 * (2 * Math.floor(near / skip) + 1) ** 2, front = enough ? found.sort((p, q) => p - q)[Math.floor(found.length / 2)] : 0;
            const middle = (from[i] + to[i]) / 2, size = (r * (front || middle)) / lens.focal, deep = front ? front + size : middle;
            const ray = rayOf(lens, x + 0.5, y + 0.5), c = [0, 1, 2].map((k) => (lens.eye[k] + ray[k] * deep - origin[k]) / cell), s = size / cell;
            for (let k = Math.max(0, Math.ceil(c[2] - s - 1)); k <= Math.min(nz - 1, c[2] + s + 1); k++) for (let j = Math.max(0, Math.ceil(c[1] - s - 1)); j <= Math.min(ny - 1, c[1] + s + 1); j++) for (let l = Math.max(0, Math.ceil(c[0] - s - 1)); l <= Math.min(nx - 1, c[0] + s + 1); l++) {
                const full = Math.min(1, 0.5 + s - Math.sqrt((l - c[0]) ** 2 + (j - c[1]) ** 2 + (k - c[2]) ** 2)), at = (k * ny + j) * nx + l;
                if (full > out.data[at]) out.data[at] = full;
            }
        }
    });
    return out;
}

/** A guess of the body corrected by the depths found: nothing before them, something behind them, and nothing outside the outlines. What is `given` counts more than a photo alone. */
export function corrected(guess: Volume, hull: Volume, outlines: readonly Outline[], maps: readonly DepthMap[], sure: readonly Float32Array[], thick: number, given: Volume | null = null): Volume {
    const { nx, ny, nz, origin, cell } = guess, data = new Float32Array(guess.data.length), all = data.slice();
    outlines.forEach(({ lens }, v) => {
        const m = matrixOf(lens), { depth, width, height } = maps[v], known = sure[v];
        for (let k = 0, i = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let l = 0; l < nx; l++, i++) {
            if (hull.data[i] === 0) continue;
            const x = origin[0] + l * cell, y = origin[1] + j * cell, z = origin[2] + k * cell, w = m[8] * x + m[9] * y + m[10] * z + m[11];
            const u = Math.floor((m[0] * x + m[1] * y + m[2] * z + m[3]) / w), q = Math.floor((m[4] * x + m[5] * y + m[6] * z + m[7]) / w);
            if (u < 0 || q < 0 || u >= width || q >= height) continue;
            const p = q * width + u;
            if (known[p] < 0.2) continue;
            const behind = w - depth[p];
            if (behind > thick) continue;
            const s = Math.max(-1, Math.min(1, behind / (1.5 * cell)));
            data[i] += s * known[p];
            all[i] += known[p];
        }
    });
    for (let i = 0; i < data.length; i++) {
        const own = given ? given.data[i] : 0, trust = 0.35 + 2 * own, full = Math.max(guess.data[i], own);
        data[i] = Math.min(hull.data[i], 0.5 + (0.5 * (data[i] + trust * (2 * full - 1))) / (all[i] + trust));
    }
    return { ...guess, data };
}

/** The guess as one closed surface. */
export function skinOf(body: Volume, sigma = 1): Mesh {
    return surfaceOf(softened(body, sigma), 0.5, 3);
}

