import type { Rgba } from './png.js';

/** 3 by 5 pixel glyphs, one row per string: enough for `120f 4.00s` or a plate's name without a font file or a text renderer. */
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
    a: ['010', '101', '111', '101', '101'],
    b: ['110', '101', '110', '101', '110'],
    c: ['011', '100', '100', '100', '011'],
    d: ['110', '101', '101', '101', '110'],
    e: ['111', '100', '110', '100', '111'],
    f: ['011', '010', '111', '010', '010'],
    g: ['011', '100', '101', '101', '011'],
    h: ['101', '101', '111', '101', '101'],
    i: ['111', '010', '010', '010', '111'],
    j: ['001', '001', '001', '101', '010'],
    k: ['101', '101', '110', '101', '101'],
    l: ['100', '100', '100', '100', '111'],
    m: ['101', '111', '111', '101', '101'],
    n: ['110', '101', '101', '101', '101'],
    o: ['010', '101', '101', '101', '010'],
    p: ['110', '101', '110', '100', '100'],
    q: ['010', '101', '101', '111', '011'],
    r: ['110', '101', '110', '101', '101'],
    s: ['011', '100', '010', '001', '110'],
    t: ['111', '010', '010', '010', '010'],
    u: ['101', '101', '101', '101', '111'],
    v: ['101', '101', '101', '101', '010'],
    w: ['101', '101', '111', '111', '101'],
    x: ['101', '101', '010', '101', '101'],
    y: ['101', '101', '010', '010', '010'],
    z: ['111', '001', '010', '100', '111'],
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

/** `image` at half its size, each pixel the mean of four. */
export function halved(image: Rgba): Rgba {
    const width = image.width >> 1;
    const height = image.height >> 1;
    const data = new Uint8Array(width * height * 4);
    const row = image.width * 4;
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width * 4; x++) {
            const at = 2 * y * row + (x >> 2) * 8 + (x & 3);
            data[(y * width) * 4 + x] = (image.data[at] + image.data[at + 4] + image.data[at + row] + image.data[at + row + 4] + 2) >> 2;
        }
    }
    return { width, height, data };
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
