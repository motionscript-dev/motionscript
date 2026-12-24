// The sun in a picture of the sky, taken out of it to be a light of its own.

import type { Panorama } from "../doc";
import { type FloatImage, fromHalf, halfRows, toHalf } from "./hdr";

type Rgb = readonly [number, number, number];

export interface SkySun {
    /** Towards the sun, as the picture lies (+X its middle, +Y up). */
    direction: Rgb;
    /** Its light on a surface that faces it, linear: exactly what the picture lost. */
    color: Rgb;
}

/** Where a picture's sun is, and what is behind it. */
interface Disc {
    direction: Rgb;
    /** Cosine of its radius, glow included. */
    edge: number;
    /** The sky around it. */
    around: Rgb;
}

const luma = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/** Radii a sun's glow is measured at: degrees a ring, and how far out. */
const RING = 0.25, REACH = 12;
/** A sun is no wider than this with its glow, in degrees; a window, a lamp's shade or a bright cloud is. */
const WIDEST = 6;
/** The least share of a sky's light that is worth a light of its own. */
const SHARE = 0.08;

/** Calls `visit` for each texel within `degrees` of `to`, with its place, its solid angle and the cosine from `to`. */
function around(width: number, height: number, to: Rgb, degrees: number, visit: (at: number, area: number, cos: number, d: Rgb) => void): void {
    const reach = (degrees * Math.PI) / 180, edge = Math.cos(reach), theta0 = Math.acos(Math.max(-1, Math.min(1, to[1])));
    const y0 = Math.max(0, Math.floor(((theta0 - reach) / Math.PI) * height) - 1), y1 = Math.min(height - 1, Math.ceil(((theta0 + reach) / Math.PI) * height) + 1);
    for (let y = y0; y <= y1; y++) {
        const theta = ((y + 0.5) / height) * Math.PI, s = Math.sin(theta), c = Math.cos(theta);
        const area = s * (Math.PI / height) * ((2 * Math.PI) / width);
        for (let x = 0; x < width; x++) {
            const phi = ((x + 0.5) / width - 0.5) * 2 * Math.PI;
            const d: Rgb = [s * Math.cos(phi), c, s * Math.sin(phi)];
            const cos = d[0] * to[0] + d[1] * to[1] + d[2] * to[2];
            if (cos >= edge) visit(y * width + x, area, cos, d);
        }
    }
}

/** All of a picture's light, by solid angle, and its brightest texel. */
function light(width: number, height: number, at: (i: number) => number): { flux: [number, number, number]; peak: number } {
    const flux: [number, number, number] = [0, 0, 0];
    let peak = 0, top = -1;
    for (let y = 0; y < height; y++) {
        const area = Math.sin(((y + 0.5) / height) * Math.PI) * (Math.PI / height) * ((2 * Math.PI) / width);
        let r = 0, g = 0, b = 0;
        for (let x = 0; x < width; x++) {
            const i = (y * width + x) * 4, cr = at(i), cg = at(i + 1), cb = at(i + 2);
            r += cr; g += cg; b += cb;
            const l = luma(cr, cg, cb);
            if (l > top) { top = l; peak = y * width + x; }
        }
        flux[0] += r * area; flux[1] += g * area; flux[2] += b * area;
    }
    return { flux, peak };
}

/** The sun: small, far brighter than the sky around it, above the ground, and a good part of all the light. */
function findDisc({ width, height, data }: FloatImage, flux: Rgb, peak: number): Disc | null {
    const theta = ((Math.floor(peak / width) + 0.5) / height) * Math.PI, phi = (((peak % width) + 0.5) / width - 0.5) * 2 * Math.PI;
    let to: Rgb = [Math.sin(theta) * Math.cos(phi), Math.cos(theta), Math.sin(theta) * Math.sin(phi)];
    const l = (i: number) => luma(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]);
    const floor = l(peak) * 0.1;
    // Its brightest texel is anywhere on it: go to the middle of what is bright.
    for (let pass = 0; pass < 3; pass++) {
        const sum = [0, 0, 0];
        around(width, height, to, 2, (i, area, _cos, d) => {
            const w = l(i) - floor;
            if (w > 0) for (let c = 0; c < 3; c++) sum[c] += d[c] * w * area;
        });
        const n = Math.hypot(sum[0], sum[1], sum[2]);
        if (!(n > 0)) return null;
        to = [sum[0] / n, sum[1] / n, sum[2] / n];
    }
    if (to[1] < -0.02) return null;

    const rings = Array.from({ length: REACH / RING }, () => [0, 0, 0, 0]);
    around(width, height, to, REACH, (i, area, cos) => {
        const ring = rings[Math.min(rings.length - 1, Math.floor(((Math.acos(Math.min(1, cos)) * 180) / Math.PI) / RING))]!;
        for (let c = 0; c < 3; c++) ring[c] += data[i * 4 + c] * area;
        ring[3] += area;
    });
    const mean = (list: readonly number[][]): Rgb => {
        const s = list.reduce((a, r) => a.map((v, c) => v + r[c]!), [0, 0, 0, 0]);
        return s[3]! > 0 ? [s[0]! / s[3]!, s[1]! / s[3]!, s[2]! / s[3]!] : [0, 0, 0];
    };
    const sky = luma(...mean(rings.slice(8 / RING)));
    let out = 0;
    while (out < rings.length && (rings[out]![3] === 0 || luma(...mean([rings[out]!])) > sky * 3)) out++;
    if (out === 0 || out * RING > WIDEST) return null;
    const removed = rings.slice(0, out).reduce((a, r) => a + luma(r[0]!, r[1]!, r[2]!) - sky * r[3]!, 0);
    if (removed < SHARE * luma(...flux)) return null;
    return { direction: to, edge: Math.cos((out * RING * Math.PI) / 180), around: mean(rings.slice(out, out + 2 / RING)) };
}

/** A picture of the sky as the renderer takes it, whole and without its sun. */
export class Sky {
    readonly whole: Panorama;
    private readonly disc: Disc | null;
    private readonly flux: Rgb;
    private bare?: Panorama & { sun: SkySun };

    constructor(image: FloatImage, maxWidth: number) {
        // Looked for before half floats cut its brightness down.
        const { flux, peak } = light(image.width, image.height, (i) => image.data[i]!);
        this.flux = flux;
        this.disc = findDisc(image, flux, peak);
        this.whole = halfRows(image, maxWidth);
    }

    /** The picture with its sun filled in by the sky around it, and the light that took away. `null` when it has none. */
    withoutSun(): (Panorama & { sun: SkySun }) | null {
        if (!this.disc) return null;
        if (this.bare) return this.bare;
        const { width, height } = this.whole, { direction, edge, around: fill } = this.disc;
        const data = this.whole.data.slice();
        const half = fill.map(toHalf), most = luma(...fill);
        // A texel more, for what filtering the picture down spread.
        const degrees = (Math.acos(edge) * 180) / Math.PI + 360 / width;
        around(width, height, direction, degrees, (i) => {
            if (luma(fromHalf(data[i * 4]), fromHalf(data[i * 4 + 1]), fromHalf(data[i * 4 + 2])) > most) data.set(half, i * 4);
        });
        const left = light(width, height, (i) => fromHalf(data[i]!)).flux;
        const color: Rgb = [Math.max(0, this.flux[0] - left[0]), Math.max(0, this.flux[1] - left[1]), Math.max(0, this.flux[2] - left[2])];
        return (this.bare = { width, height, data, sun: { direction, color } });
    }
}
