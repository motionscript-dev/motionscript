import { eachDot, GLYPH_ADVANCE, GLYPH_HEIGHT } from "./bitmap-font";
import type { StagePicture3D } from "./stage";

const DOT = 2;
export const SHEET_GAP = 8;
const LABEL = GLYPH_HEIGHT * DOT + 8;
const BACKGROUND: Colour = [24, 24, 27];
const INK: Colour = [235, 235, 240];

export type Colour = readonly [number, number, number];

export interface SheetCell {
    /** Where the frame sits in the sheet, in pixels. */
    x: number;
    y: number;
    w: number;
    h: number;
}

/** Frames in rows of `cols`, each over its label, on a dark ground. */
export function composeSheet(frames: ReadonlyArray<{ image: StagePicture3D; label: string }>, cols: number): { sheet: StagePicture3D; cells: SheetCell[] } {
    const w = Math.max(...frames.map((f) => f.image.width));
    const h = Math.max(...frames.map((f) => f.image.height));
    const columns = Math.max(1, Math.min(cols, frames.length));
    const rows = Math.ceil(frames.length / columns);
    const sheet = blank(SHEET_GAP + columns * (w + SHEET_GAP), SHEET_GAP + rows * (h + LABEL + SHEET_GAP), BACKGROUND);
    const cells = frames.map((frame, i) => {
        const x = SHEET_GAP + (i % columns) * (w + SHEET_GAP);
        const y = SHEET_GAP + Math.floor(i / columns) * (h + LABEL + SHEET_GAP);
        blit(sheet, frame.image, x, y);
        drawText(sheet, frame.label, x, y + h + 5, { width: w });
        return { x, y, w: frame.image.width, h: frame.image.height };
    });
    return { sheet, cells };
}

/** How many of `count` frames of a shape go in a row of a sheet of at most `most`, so that each is as large as it can be, and how wide that is. */
export function bestColumns(count: number, aspect: number, most: { width: number; height: number }, wanted?: number): { columns: number; cell: number } {
    const wide = (columns: number) => {
        const rows = Math.ceil(count / columns);
        return Math.min((most.width - SHEET_GAP) / columns - SHEET_GAP, ((most.height - SHEET_GAP) / rows - LABEL - SHEET_GAP) * aspect);
    };
    const columns = wanted !== undefined ? Math.max(1, Math.min(count, wanted)) : Array.from({ length: count }, (_, i) => i + 1).reduce((best, n) => (wide(n) > wide(best) + 1 ? n : best), 1);
    return { columns, cell: Math.max(16, Math.floor(wide(columns))) };
}

export function blank(width: number, height: number, [r, g, b]: Colour): StagePicture3D {
    const data = new Uint8Array(width * height * 4);
    for (let i = 0; i < data.length; i += 4) {
        data[i] = r;
        data[i + 1] = g;
        data[i + 2] = b;
        data[i + 3] = 255;
    }
    return { width, height, data };
}

/** Composited over what is there, so a transparent frame shows the ground. */
function blit(into: StagePicture3D, image: StagePicture3D, left: number, top: number): void {
    for (let y = 0; y < image.height; y++) {
        for (let x = 0; x < image.width; x++) {
            const s = (y * image.width + x) * 4;
            const d = ((top + y) * into.width + left + x) * 4;
            const a = image.data[s + 3] / 255;
            for (let c = 0; c < 3; c++) into.data[d + c] = Math.round(image.data[s + c] * a + into.data[d + c] * (1 - a));
        }
    }
}

/** `image` at another size, each pixel the average of what it covers. */
export function resizePicture({ width: w, height: h, data }: StagePicture3D, width: number, height: number): StagePicture3D {
    if (w === width && h === height) return { width, height, data: new Uint8Array(data) };
    const across = coverage(w, width), down = coverage(h, height);
    const out = new Uint8Array(width * height * 4);
    // Rows first, into sums weighted by alpha, so what is see-through adds no colour.
    const rows = new Float32Array(width * h * 4);
    for (let y = 0; y < h; y++) {
        across.forEach((cover, x) => {
            const to = (y * width + x) * 4;
            for (const [i, weight] of cover) {
                const from = (y * w + i) * 4, a = data[from + 3] * weight;
                for (let c = 0; c < 3; c++) rows[to + c] += data[from + c] * a;
                rows[to + 3] += a;
            }
        });
    }
    down.forEach((cover, y) => {
        for (let x = 0; x < width; x++) {
            const sum = [0, 0, 0, 0];
            for (const [i, weight] of cover) for (let c = 0; c < 4; c++) sum[c] += rows[(i * width + x) * 4 + c] * weight;
            const to = (y * width + x) * 4;
            if (sum[3] > 0) for (let c = 0; c < 3; c++) out[to + c] = Math.round(sum[c] / sum[3]);
            out[to + 3] = Math.round(sum[3]);
        }
    });
    return { width, height, data: out };
}

/** Per pixel of `to`, the pixels of `from` under it and how much of it each is. */
function coverage(from: number, to: number): [index: number, weight: number][][] {
    const step = from / to;
    return Array.from({ length: to }, (_, k) => {
        const start = k * step, end = Math.min(from, start + step);
        const cover: [number, number][] = [];
        for (let i = Math.floor(start); i < end - 1e-9; i++) cover.push([i, (Math.min(end, i + 1) - Math.max(start, i)) / step]);
        return cover;
    });
}

/** Two pixels a dot, or one where it would run past `width`. */
export function drawText(into: StagePicture3D, text: string, left: number, top: number, { width = Infinity, colour = INK }: { width?: number; colour?: Colour } = {}): void {
    const size = text.length * GLYPH_ADVANCE * DOT > width ? 1 : DOT;
    eachDot(text, (gx, gy) => fillRect(into, left + gx * size, top + gy * size, size, size, colour));
}

export function fillRect(into: StagePicture3D, left: number, top: number, width: number, height: number, colour: Colour): void {
    for (let y = Math.max(0, top); y < Math.min(into.height, top + height); y++) {
        for (let x = Math.max(0, left); x < Math.min(into.width, left + width); x++) into.data.set(colour, (y * into.width + x) * 4);
    }
}
