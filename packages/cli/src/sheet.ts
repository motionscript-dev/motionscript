import { eachDot, GLYPH_ADVANCE, GLYPH_HEIGHT } from './bitmap-font.js';
import type { Rgba } from './png.js';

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
export function composeSheet(frames: ReadonlyArray<{ image: Rgba; label: string }>, cols: number): { sheet: Rgba; cells: SheetCell[] } {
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

export function blank(width: number, height: number, [r, g, b]: Colour): Rgba {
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
function blit(into: Rgba, image: Rgba, left: number, top: number): void {
    for (let y = 0; y < image.height; y++) {
        for (let x = 0; x < image.width; x++) {
            const s = (y * image.width + x) * 4;
            const d = ((top + y) * into.width + left + x) * 4;
            const a = image.data[s + 3] / 255;
            for (let c = 0; c < 3; c++) into.data[d + c] = Math.round(image.data[s + c] * a + into.data[d + c] * (1 - a));
        }
    }
}

/** Two pixels a dot, or one where it would run past `width`. */
export function drawText(into: Rgba, text: string, left: number, top: number, { width = Infinity, colour = INK }: { width?: number; colour?: Colour } = {}): void {
    const size = text.length * GLYPH_ADVANCE * DOT > width ? 1 : DOT;
    eachDot(text, (gx, gy) => fillRect(into, left + gx * size, top + gy * size, size, size, colour));
}

export function fillRect(into: Rgba, left: number, top: number, width: number, height: number, colour: Colour): void {
    for (let y = Math.max(0, top); y < Math.min(into.height, top + height); y++) {
        for (let x = Math.max(0, left); x < Math.min(into.width, left + width); x++) into.data.set(colour, (y * into.width + x) * 4);
    }
}
