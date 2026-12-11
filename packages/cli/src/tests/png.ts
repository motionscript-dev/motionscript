import fs from 'node:fs';
import { decodePng } from '../png.js';

/** RGBA at (x, y) of a PNG file the renderer wrote. */
export function pixelOf(file: string, x: number, y: number): number[] {
    const { width, data } = decodePng(fs.readFileSync(file));
    const o = (y * width + x) * 4;
    return [...data.subarray(o, o + 4)];
}
