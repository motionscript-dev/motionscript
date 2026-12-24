/** How many levels of 255 one pixel can add: an edge that lands a pixel over counts as little as a soft change does. */
const CAP = 8;
const BLOCK = 32;

export interface SoftDifference {
    /** The largest mean difference of any 32×32 block, in levels. */
    block: number;
    /** The mean difference of the whole picture, in levels. */
    mean: number;
}

/**
 * The broad, soft change between two RGBA pictures of one size, which a count of changed pixels misses: differences
 * keep their sign, so noise and dither cancel out, and what is left is light that got brighter, darker or another colour.
 */
export function softDifference(a: Uint8Array, b: Uint8Array, width: number, height: number): SoftDifference {
    // Sums over the rectangle from the corner, so a block costs four reads.
    const row = width + 1;
    const sums = new Float64Array(row * (height + 1) * 3);
    for (let y = 0; y < height; y++) {
        const run = [0, 0, 0];
        for (let x = 0; x < width; x++) {
            for (let c = 0; c < 3; c++) {
                const at = (y * width + x) * 4 + c;
                run[c]! += Math.max(-CAP, Math.min(CAP, b[at]! - a[at]!));
                sums[((y + 1) * row + x + 1) * 3 + c] = sums[(y * row + x + 1) * 3 + c]! + run[c]!;
            }
        }
    }
    const over = (x: number, y: number, w: number, h: number) => Math.max(...[0, 1, 2].map(c => {
        const at = (px: number, py: number) => sums[(py * row + px) * 3 + c]!;
        return Math.abs(at(x + w, y + h) - at(x, y + h) - at(x + w, y) + at(x, y)) / (w * h);
    }));
    const [w, h] = [Math.min(BLOCK, width), Math.min(BLOCK, height)];
    let block = 0;
    for (let y = 0; y + h <= height; y += BLOCK / 4) {
        for (let x = 0; x + w <= width; x += BLOCK / 4) block = Math.max(block, over(x, y, w, h));
    }
    return { block, mean: over(0, 0, width, height) };
}
