import type { Rgba } from './png.js';

/** 3 by 5 pixel glyphs, one row per string: enough for `120f 4.00s` without a font file or a text renderer. */
const GLYPHS: Record<string, readonly string[]> = {
    '0': ['111', '101', '101', '101', '111'],
    '1': ['010', '110', '010', '010', '111'],
    '2': ['111', '001', '111', '100', '111'],
    '3': ['111', '001', '111', '001', '111'],
    '4': ['101', '101', '111', '001', '001'],
    '5': ['111', '100', '111', '001', '111'],
    '6': ['111', '100', '111', '101', '111'],
    '7': ['111', '001', '001', '001', '001'],
    '8': ['111', '101', '111', '101', '111'],
    '9': ['111', '101', '111', '001', '111'],
    '.': ['000', '000', '000', '000', '010'],
    '-': ['000', '000', '111', '000', '000'],
    f: ['011', '010', '111', '010', '010'],
    s: ['011', '100', '010', '001', '110'],
    ' ': ['000', '000', '000', '000', '000'],
};

const DOT = 2;
const GAP = 8;
const LABEL = 5 * DOT + 6;
const BACKGROUND = [24, 24, 27];
const INK = [235, 235, 240];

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
    const width = GAP + columns * (w + GAP);
    const height = GAP + rows * (h + LABEL + GAP);
    const data = new Uint8Array(width * height * 4);
    for (let i = 0; i < data.length; i += 4) {
        data[i] = BACKGROUND[0];
        data[i + 1] = BACKGROUND[1];
        data[i + 2] = BACKGROUND[2];
        data[i + 3] = 255;
    }
    const sheet = { width, height, data };
    const cells = frames.map((frame, i) => {
        const x = GAP + (i % columns) * (w + GAP);
        const y = GAP + Math.floor(i / columns) * (h + LABEL + GAP);
        blit(sheet, frame.image, x, y);
        drawLabel(sheet, frame.label, x, y + h + 4);
        return { x, y, w: frame.image.width, h: frame.image.height };
    });
    return { sheet, cells };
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

function drawLabel(into: Rgba, text: string, left: number, top: number): void {
    let x = left;
    for (const char of text) {
        const glyph = GLYPHS[char] ?? GLYPHS[' '];
        glyph.forEach((row, gy) => {
            [...row].forEach((bit, gx) => {
                if (bit !== '1') return;
                for (let dy = 0; dy < DOT; dy++) {
                    for (let dx = 0; dx < DOT; dx++) {
                        const px = x + gx * DOT + dx;
                        const py = top + gy * DOT + dy;
                        if (px >= into.width || py >= into.height) continue;
                        const d = (py * into.width + px) * 4;
                        into.data[d] = INK[0];
                        into.data[d + 1] = INK[1];
                        into.data[d + 2] = INK[2];
                    }
                }
            });
        });
        x += 4 * DOT;
    }
}
