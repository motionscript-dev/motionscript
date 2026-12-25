import type { SubjectMask } from "@motionscript/core";
import type { PhotoView } from "../stage3d/photo-view";
import type { StagePicture3D } from "../stage3d/stage";
import { eachPixel } from "./raster";
import type { WrapSurface } from "./surface";

export interface WrapPhoto {
    name: string;
    picture: StagePicture3D;
    view: PhotoView;
    /** Where the subject is, of the photo's size. */
    mask?: SubjectMask | null;
    /** Where something stands in front of it. */
    hidden?: SubjectMask | null;
}

const LINEAR = Float32Array.from({ length: 256 }, (_, i) => { const c = i / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
/** Linear, of a byte of a picture. */
export const toLinear = (byte: number) => LINEAR[byte];
export const toSrgb = (c: number) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);
/** So dark that its colour is mostly noise. */
const DARK = 0.0015;

/** Beside what is named as standing before the subject a photo fades out over so many pixels, of 1600: its shadow and its shine reach further than itself, and another photo goes on there. */
const BESIDE = 40;

/** One photo read as what it says of the surface. */
export class PhotoLook {
    readonly width: number;
    readonly height: number;
    private readonly pixels: Uint8Array;
    private readonly view: PhotoView;
    private readonly depth: Float32Array;
    /** 0 to 255: how surely a pixel shows what the model has there, and not what is beside, before or behind it. */
    private readonly trust: Uint8Array;
    private readonly slack: number;
    /** By kind: the photo without its fine detail, in `soft` pixels to one, as sums of red, green, blue and weight. */
    private readonly low = new Map<number, Float32Array>();
    private readonly step: number;
    private readonly lw: number;
    private readonly lh: number;

    constructor(surface: WrapSurface, { picture, view, mask, hidden }: WrapPhoto) {
        const { width, height } = picture, count = width * height;
        this.width = width;
        this.height = height;
        this.pixels = picture.data;
        this.view = view;
        this.slack = surface.size * 0.005;
        const depth = (this.depth = new Float32Array(count).fill(Infinity)), shown = new Uint16Array(count);
        const { at, index, kind } = surface, q = new Float64Array(9);
        for (let t = 0; t < kind.length; t++) {
            let behind = false;
            for (let c = 0; c < 3; c++) {
                const v = index[t * 3 + c] * 3, d = this.project(at[v], at[v + 1], at[v + 2]);
                if (!(d > 0)) behind = true;
                q[c * 3] = this.x; q[c * 3 + 1] = this.y; q[c * 3 + 2] = 1 / d;
            }
            if (behind) continue;
            const k = kind[t] + 1;
            eachPixel(q[0], q[1], q[3], q[4], q[6], q[7], 0, 0, width, height, (x, y, b, c) => {
                const d = 1 / (q[2] + (q[5] - q[2]) * b + (q[8] - q[2]) * c), i = y * width + x;
                if (d < depth[i]) { depth[i] = d; shown[i] = k; }
            });
        }
        this.trust = this.trusted(shown, mask, hidden);
        // Shading and tint go with what is larger than this, texture with what is smaller.
        const long = Math.max(this.view.perUnit(this.middleDepth()) * surface.size * 0.012, 4);
        this.step = Math.max(1, Math.round(long / 3));
        this.lw = Math.ceil(width / this.step) + 1;
        this.lh = Math.ceil(height / this.step) + 1;
        this.soften(shown);
    }

    private x = 0;
    private y = 0;
    /** Puts where a place is seen into `x` and `y`, and answers how deep it lies. */
    private project(px: number, py: number, pz: number): number {
        const { eye, right, up, forward, frame } = this.view, dx = px - eye[0], dy = py - eye[1], dz = pz - eye[2];
        const d = dx * forward[0] + dy * forward[1] + dz * forward[2], k = this.view.perUnit(d);
        this.x = frame.width / 2 - frame.x + (dx * right[0] + dy * right[1] + dz * right[2]) * k;
        this.y = frame.height / 2 - frame.y - (dx * up[0] + dy * up[1] + dz * up[2]) * k;
        return d;
    }

    private middleDepth(): number {
        let sum = 0, n = 0;
        for (let i = 0; i < this.depth.length; i += 97) if (this.depth[i] < Infinity) { sum += this.depth[i]; n++; }
        return n > 0 ? sum / n : 1;
    }

    /** The way to the lens from a place, and the photo's pixels to a unit there. */
    toward(px: number, py: number, pz: number, out: Float64Array): number {
        const { eye, forward, camera } = this.view;
        if (camera.type === "orthographic") { out[0] = -forward[0]; out[1] = -forward[1]; out[2] = -forward[2]; return this.view.perUnit(1); }
        const x = eye[0] - px, y = eye[1] - py, z = eye[2] - pz, l = Math.hypot(x, y, z) || 1;
        out[0] = x / l; out[1] = y / l; out[2] = z / l;
        return this.view.perUnit(l);
    }

    /** The camera's right, its up and the way back from what it looks at. */
    axes() {
        const { right, up, forward: [x, y, z] } = this.view;
        return [right, up, [-x, -y, -z]] as const;
    }

    private trusted(shown: Uint16Array, mask: SubjectMask | null | undefined, hidden: SubjectMask | null | undefined): Uint8Array {
        const { width, height, depth } = this, count = width * height, long = Math.max(width, height) / 1600, step = this.slack * 1.6;
        // Beside what is not the subject; and, wider, behind the edge of what stands before it, which a form a little off draws elsewhere.
        const rim = new Float32Array(count), far = new Float32Array(count), before = hidden ? new Float32Array(count) : null;
        for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
            const i = y * width + x;
            rim[i] = shown[i] === 0 || (mask && !mask.data[i]) ? 0 : 1e6;
            if (before) before[i] = hidden!.data[i] ? 0 : 1e6;
            far[i] = 1e6;
            for (const j of [x > 0 ? i - 1 : i, x < width - 1 ? i + 1 : i, y > 0 ? i - width : i, y < height - 1 ? i + width : i]) if (depth[i] - depth[j] > step) far[i] = 0;
        }
        grow(rim, width, height);
        grow(far, width, height);
        if (before) grow(before, width, height);
        const out = new Uint8Array(count);
        for (let i = 0; i < count; i++) out[i] = 255 * Math.min(1, Math.max(0, (rim[i] / long - 1.5) / 4), Math.max(0, (far[i] / long - 4) / 8), before ? Math.max(0, (before[i] / long - 1.5) / BESIDE) : 1);
        return out;
    }

    /** By kind, so that light wood does not shine into the bark beside it. */
    private soften(shown: Uint16Array): void {
        const { width, height, pixels, trust, step, lw, lh, low } = this;
        for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
            const i = y * width + x, weight = trust[i];
            if (weight < 8) continue;
            let sums = low.get(shown[i] - 1);
            if (!sums) low.set(shown[i] - 1, (sums = new Float32Array(lw * lh * 4)));
            const to = (Math.floor(y / step) * lw + Math.floor(x / step)) * 4;
            for (let c = 0; c < 3; c++) sums[to + c] += LINEAR[pixels[i * 4 + c]] * weight;
            sums[to + 3] += weight;
        }
        for (const [kind, sums] of low) low.set(kind, blur(sums, lw, lh, 3));
    }

    /**
     * How surely this photo shows the place, 0 to 1. What it shows goes into `out`: its colour without fine detail,
     * linear, and how much lighter or darker than that it is just there, as logarithms.
     */
    see(px: number, py: number, pz: number, kind: number, out: Float64Array): number {
        const d = this.project(px, py, pz), { x, y, width, height } = this;
        if (!(d > 0) || !(x > 1 && y > 1 && x < width - 2 && y < height - 2)) return 0;
        const u = x - 0.5, v = y - 0.5, i = Math.floor(u), j = Math.floor(v), a = u - i, b = v - j, at = j * width + i;
        const { depth, trust, pixels } = this;
        const seen = Math.max(depth[at], depth[at + 1], depth[at + width], depth[at + width + 1]);
        const front = 1 - (d - seen) / this.slack;
        if (!(front > 0)) return 0;
        const w00 = (1 - a) * (1 - b), w10 = a * (1 - b), w01 = (1 - a) * b, w11 = a * b;
        const sure = (trust[at] * w00 + trust[at + 1] * w10 + trust[at + width] * w01 + trust[at + width + 1] * w11) / 255 * Math.min(1, front * 2);
        if (sure < 0.02) return 0;
        const sums = this.low.get(kind);
        if (!sums) return 0;
        const s = Math.min(this.lw - 1.001, Math.max(0, x / this.step - 0.5)), r = Math.min(this.lh - 1.001, Math.max(0, y / this.step - 0.5)), si = Math.floor(s), ri = Math.floor(r), sa = s - si, rb = r - ri, lo = (ri * this.lw + si) * 4, down = this.lw * 4;
        const mix = (k: number) => (sums[lo + k] * (1 - sa) + sums[lo + 4 + k] * sa) * (1 - rb) + (sums[lo + down + k] * (1 - sa) + sums[lo + down + 4 + k] * sa) * rb;
        const weight = mix(3);
        if (!(weight > 0)) return 0;
        for (let c = 0; c < 3; c++) {
            const o = at * 4 + c, here = LINEAR[pixels[o]] * w00 + LINEAR[pixels[o + 4]] * w10 + LINEAR[pixels[o + width * 4]] * w01 + LINEAR[pixels[o + width * 4 + 4]] * w11;
            const soft = Math.max(mix(c) / weight, DARK);
            out[c] = soft;
            out[c + 3] = Math.log(Math.max(here, DARK) / soft);
        }
        return sure;
    }
}

/** Distances to the nearest 0, by a two-pass chamfer. */
function grow(d: Float32Array, width: number, height: number): void {
    const relax = (i: number, j: number, by: number) => { if (d[j] + by < d[i]) d[i] = d[j] + by; };
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const i = y * width + x;
        if (x > 0) relax(i, i - 1, 1);
        if (y > 0) { relax(i, i - width, 1); if (x > 0) relax(i, i - width - 1, 1.414); if (x < width - 1) relax(i, i - width + 1, 1.414); }
    }
    for (let y = height - 1; y >= 0; y--) for (let x = width - 1; x >= 0; x--) {
        const i = y * width + x;
        if (x < width - 1) relax(i, i + 1, 1);
        if (y < height - 1) { relax(i, i + width, 1); if (x < width - 1) relax(i, i + width + 1, 1.414); if (x > 0) relax(i, i + width - 1, 1.414); }
    }
}

/** Four numbers a pixel, by a bell `sigma` pixels wide. */
function blur(from: Float32Array, width: number, height: number, sigma: number): Float32Array {
    const reach = Math.ceil(sigma * 2.5), bell = Array.from({ length: reach * 2 + 1 }, (_, i) => Math.exp(-0.5 * ((i - reach) / sigma) ** 2));
    const pass = (input: Float32Array, long: number, stride: number, lines: number, next: number) => {
        const out = new Float32Array(input.length);
        for (let line = 0; line < lines; line++) for (let i = 0; i < long; i++) {
            const to = (line * next + i * stride) * 4;
            for (let k = Math.max(-reach, -i); k <= Math.min(reach, long - 1 - i); k++) {
                const w = bell[k + reach], o = to + k * stride * 4;
                out[to] += input[o] * w; out[to + 1] += input[o + 1] * w; out[to + 2] += input[o + 2] * w; out[to + 3] += input[o + 3] * w;
            }
        }
        return out;
    };
    return pass(pass(from, width, 1, height, width), height, width, width, 1);
}
