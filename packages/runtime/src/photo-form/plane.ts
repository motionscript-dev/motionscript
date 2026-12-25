/** One number for each pixel. */
export interface Plane {
    width: number;
    height: number;
    data: Float32Array;
}

export const planeOf = (width: number, height: number): Plane => ({ width, height, data: new Float32Array(width * height) });

/** Sums over `2r + 1` pixels each way, in place. */
export function boxSum(data: Float32Array, width: number, height: number, r: number, line: Float64Array, spare: Float32Array): void {
    for (let y = 0; y < height; y++) {
        const at = y * width;
        let sum = 0;
        for (let x = 0; x < r && x < width; x++) sum += data[at + x];
        for (let x = 0; x < width; x++) {
            if (x + r < width) sum += data[at + x + r];
            if (x > r) sum -= data[at + x - r - 1];
            spare[at + x] = sum;
        }
    }
    line.fill(0, 0, width);
    for (let y = 0; y < r && y < height; y++) for (let x = 0, at = y * width; x < width; x++) line[x] += spare[at + x];
    for (let y = 0; y < height; y++) {
        const at = y * width, add = (y + r) * width, less = (y - r - 1) * width;
        if (y + r < height) for (let x = 0; x < width; x++) line[x] += spare[add + x];
        if (y > r) for (let x = 0; x < width; x++) line[x] -= spare[less + x];
        for (let x = 0; x < width; x++) data[at + x] = line[x];
    }
}

/** About a gaussian of `sigma` pixels: three boxes. */
export function blurred({ width, height, data }: Plane, sigma: number): Plane {
    const out = data.slice();
    if (sigma < 0.6) {
        if (sigma > 0) tent(out, width, height, sigma);
        return { width, height, data: out };
    }
    const r = Math.max(1, Math.round((Math.sqrt(4 * sigma * sigma + 1) - 1) / 2)), line = new Float64Array(width), spare = new Float32Array(data.length);
    const ones = new Float32Array(data.length).fill(1);
    boxSum(ones, width, height, r, line, spare);
    for (let k = 0; k < 3; k++) {
        boxSum(out, width, height, r, line, spare);
        for (let i = 0; i < out.length; i++) out[i] /= ones[i];
    }
    return { width, height, data: out };
}

function tent(data: Float32Array, width: number, height: number, sigma: number): void {
    const side = Math.min(0.25, (sigma * sigma) / 2), mid = 1 - 2 * side, from = data.slice();
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) { const i = y * width + x; data[i] = from[i] * mid + (from[x > 0 ? i - 1 : i] + from[x < width - 1 ? i + 1 : i]) * side; }
    from.set(data);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) { const i = y * width + x; data[i] = from[i] * mid + (from[y > 0 ? i - width : i] + from[y < height - 1 ? i + width : i]) * side; }
}

/** Averaged down by a whole number of pixels. */
export function halved({ width, height, data }: Plane, by: number): Plane {
    if (by === 1) return { width, height, data };
    const out = planeOf(Math.floor(width / by), Math.floor(height / by));
    for (let y = 0; y < out.height; y++) {
        for (let x = 0; x < out.width; x++) {
            let sum = 0;
            for (let v = 0; v < by; v++) for (let u = 0, at = (y * by + v) * width + x * by; u < by; u++) sum += data[at + u];
            out.data[y * out.width + x] = sum / (by * by);
        }
    }
    return out;
}

/** Between pixels, held at the edge. */
export function sampled({ width, height, data }: Plane, x: number, y: number): number {
    const u = Math.min(width - 1.001, Math.max(0, x - 0.5)), v = Math.min(height - 1.001, Math.max(0, y - 0.5)), i = Math.floor(u), j = Math.floor(v), a = u - i, b = v - j, at = j * width + i;
    return (data[at] * (1 - a) + data[at + 1] * a) * (1 - b) + (data[at + width] * (1 - a) + data[at + width + 1] * a) * b;
}

/** What of a photo two photos can be compared by: its fine pattern, without broad light and shade, as strong everywhere. A small `sigma` keeps out shadows that move over a thing which was turned before a lamp: they are matched like matter. `inside` is 1 on the subject. */
export function pattern(gray: Plane, inside: Plane, sigma: number): Plane {
    const { width, height } = gray, n = gray.data.length, part = planeOf(width, height);
    const weight = blurred(inside, sigma), wide = blurred(inside, sigma * 1.5);
    for (let i = 0; i < n; i++) part.data[i] = gray.data[i] * inside.data[i];
    const low = blurred(part, sigma);
    for (let i = 0; i < n; i++) part.data[i] = (gray.data[i] - low.data[i] / (weight.data[i] + 1e-3)) * inside.data[i];
    const power = blurred({ width, height, data: part.data.map((v) => v * v) }, sigma * 1.5);
    for (let i = 0; i < n; i++) part.data[i] = (part.data[i] / (Math.sqrt(Math.max(0, power.data[i]) / (wide.data[i] + 1e-3)) + 1.5)) * 20;
    return part;
}
