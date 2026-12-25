import { GLYPH_ADVANCE, GLYPH_HEIGHT } from "./bitmap-font";
import type { PictureSize3D } from "./camera";
import { Stage3DError } from "./error";
import type { Outline3D } from "./cut-out";
import type { Region3D } from "./photo-view";
import { bestColumns, blank, composeSheet, drawText, fillRect, resizePicture, type Colour, type SheetCell } from "./sheet";
import type { StagePicture3D } from "./stage";

export interface CloseUpOptions {
    /** The part of the picture to look at, in its pixels. Default all of it. */
    region?: Region3D;
    /** Points already marked there, drawn as crosses with their names. */
    marks?: readonly { name: string; pixel: readonly [number, number] }[];
    /** The subject's outline, and the rough one it was made from. */
    outline?: Outline3D;
    rough?: Outline3D;
    /** The longest side of the answer without its margins, in pixels. Default 1200. */
    size?: number;
}

export interface CloseUp {
    picture: StagePicture3D;
    /** The part shown, whole pixels inside the picture. */
    region: Region3D;
    /** The picture's pixels from one line to the next. */
    step: number;
    /** Pixels of the answer for one of the picture. */
    zoom: number;
}

const MARGIN: PictureSize3D = { width: 5 * GLYPH_ADVANCE * 2 + 6, height: GLYPH_HEIGHT * 2 + 8 };
const GROUND: Colour = [24, 24, 27], MARK: Colour = [255, 0, 170], DARK: Colour = [0, 0, 0], ROUGH: Colour = [255, 225, 0];
/** Pixels of the answer between two lines, at least. */
const APART = 64;

/**
 * Part of a picture enlarged under a grid that is labelled with the picture's own pixels, to read off exactly where
 * something is. A point is written down as the numbers on the lines, not as where it is in the answer.
 */
export function closeUp(image: StagePicture3D, { region, marks = [], outline, rough, size = 1200 }: CloseUpOptions = {}): CloseUp {
    const { x = 0, y = 0, width = image.width, height = image.height } = region ?? {};
    const left = Math.max(0, Math.floor(x)), top = Math.max(0, Math.floor(y));
    const shown: Region3D = { x: left, y: top, width: Math.min(image.width, Math.ceil(x + width)) - left, height: Math.min(image.height, Math.ceil(y + height)) - top };
    if (!(shown.width >= 1 && shown.height >= 1)) {
        throw new Stage3DError(`The part at ${x}, ${y} of ${width} x ${height} pixels is outside the picture, which is ${image.width} x ${image.height}.`, "INVALID_REGION", "Name one by its left, top, width and height in the picture's pixels.");
    }
    const zoom = Math.min(16, size / Math.max(shown.width, shown.height));
    const w = Math.max(1, Math.round(shown.width * zoom)), h = Math.max(1, Math.round(shown.height * zoom));
    const cut = blank(shown.width, shown.height, GROUND);
    for (let row = 0; row < shown.height; row++) for (let column = 0; column < shown.width; column++) {
        const from = ((top + row) * image.width + left + column) * 4, to = (row * shown.width + column) * 4, a = image.data[from + 3] / 255;
        for (let c = 0; c < 3; c++) cut.data[to + c] = Math.round(image.data[from + c] * a + cut.data[to + c] * (1 - a));
    }
    const large = resizePicture(cut, w, h);
    const picture = blank(MARGIN.width + w, MARGIN.height + h, GROUND);
    for (let row = 0; row < h; row++) picture.data.set(large.data.subarray(row * w * 4, (row + 1) * w * 4), ((MARGIN.height + row) * picture.width + MARGIN.width) * 4);

    const step = [1, 2, 5].flatMap((n) => [1, 10, 100, 1000, 10000].map((ten) => n * ten)).sort((a, b) => a - b).find((n) => n * zoom >= APART) ?? 20000;
    const across = (at: number) => MARGIN.width + Math.round((at - left) * zoom), down = (at: number) => MARGIN.height + Math.round((at - top) * zoom);
    for (let at = Math.ceil(left / step) * step; at <= left + shown.width; at += step) {
        veil(picture, across(at), MARGIN.height, 1, h);
        drawText(picture, String(at), Math.min(picture.width - textWidth(String(at)), Math.max(0, across(at) - textWidth(String(at)) / 2)), 3);
    }
    for (let at = Math.ceil(top / step) * step; at <= top + shown.height; at += step) {
        veil(picture, MARGIN.width, down(at), w, 1);
        drawText(picture, String(at), MARGIN.width - 4 - textWidth(String(at)), Math.min(picture.height - GLYPH_HEIGHT * 2, Math.max(MARGIN.height, down(at) - GLYPH_HEIGHT)));
    }
    for (const [rings, colour, thick] of [[rough, ROUGH, 1], [outline, MARK, 2]] as const) for (const ring of rings ?? []) ring.forEach(([ax, ay], i) => {
        const [bx, by] = ring[(i + 1) % ring.length], steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) * zoom));
        for (let k = 0; k < steps; k++) {
            const x = ax + ((bx - ax) * k) / steps, y = ay + ((by - ay) * k) / steps;
            if (x >= left && y >= top && x <= left + shown.width && y <= top + shown.height) fillRect(picture, across(x), down(y), thick, thick, colour);
        }
    });
    for (const { name, pixel: [px, py] } of marks) {
        if (px < left || py < top || px > left + shown.width || py > top + shown.height) continue;
        const u = across(px), v = down(py);
        // Open in the middle, so that what is marked still shows.
        for (const [grow, colour] of [[1, DARK], [0, MARK]] as const) for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            const x0 = u + (dx < 0 ? -14 : dx > 0 ? 5 : 0), y0 = v + (dy < 0 ? -14 : dy > 0 ? 5 : 0);
            fillRect(picture, x0 - grow, y0 - grow, (dx === 0 ? 1 : 10) + 2 * grow, (dy === 0 ? 1 : 10) + 2 * grow, colour);
        }
        const label = name.toUpperCase(), long = textWidth(label), at = u + 18 + long > picture.width ? u - 18 - long : u + 18;
        fillRect(picture, at - 3, v - GLYPH_HEIGHT - 3, long + 4, GLYPH_HEIGHT * 2 + 6, DARK);
        drawText(picture, label, at, v - GLYPH_HEIGHT, { colour: [255, 190, 230] });
    }
    return { picture, region: shown, step, zoom };
}

/** A part of a picture to look at, by name. */
export type NamedRegion3D = Region3D & { name?: string };

/** The sheet {@link closeUps} lay out in, at most. */
const SHEET: PictureSize3D = { width: 1500, height: 1600 };
const MOST = 12;

/** Several parts of one picture on one sheet, each as {@link closeUp} draws it, over its name. */
export function closeUps(image: StagePicture3D, regions: readonly NamedRegion3D[], over: Pick<CloseUpOptions, "marks" | "outline" | "rough"> = {}): { sheet: StagePicture3D; parts: (Omit<CloseUp, "picture"> & SheetCell & { name: string })[] } {
    if (regions.length > MOST) throw new Stage3DError(`${regions.length} parts are too many for one sheet to read numbers off.`, "INVALID_REGION", `Look at ${MOST} at a time at most.`);
    const name = (i: number) => regions[i].name ?? String(i + 1);
    const aspect = regions.reduce((sum, { width, height }) => sum + Math.log(width / height), 0) / regions.length;
    const { cell } = bestColumns(regions.length, Math.exp(aspect), SHEET), tall = Math.max(cell / Math.exp(aspect), 1);
    const parts = regions.map((region) => closeUp(image, { ...over, region, size: Math.max(120, Math.min(cell - MARGIN.width, (tall - MARGIN.height) * Math.max(1, region.width / region.height))) }));
    const { sheet, cells } = composeSheet(parts.map(({ picture }, i) => ({ image: picture, label: name(i).toUpperCase() })), bestColumns(regions.length, Math.exp(aspect), SHEET).columns);
    return { sheet, parts: parts.map(({ region, step, zoom }, i) => ({ name: name(i), region, step, zoom, ...cells[i] })) };
}

const textWidth = (text: string) => text.length * GLYPH_ADVANCE * 2;

/** A line that shows on light and on dark. */
function veil({ width, height, data }: StagePicture3D, left: number, top: number, w: number, h: number): void {
    for (let y = Math.max(0, top); y < Math.min(height, top + h); y++) for (let x = Math.max(0, left); x < Math.min(width, left + w); x++) {
        const i = (y * width + x) * 4, ink = data[i] * 0.3 + data[i + 1] * 0.59 + data[i + 2] * 0.11 > 128 ? 0 : 255;
        for (let c = 0; c < 3; c++) data[i + c] = Math.round(data[i + c] * 0.55 + ink * 0.45);
    }
}
