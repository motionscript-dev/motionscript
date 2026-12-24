// Panoramas a scene can be lit by, as linear float RGBA rows, top first: Radiance HDR, cube faces and ordinary pictures.

export interface FloatImage {
    width: number;
    height: number;
    /** Linear RGBA, `width * height * 4`. */
    data: Float32Array;
}

/** What bytes hold, by their first ones; `null` is an ordinary image. */
export function floatKind(bytes: Uint8Array): "hdr" | "exr" | null {
    if (bytes[0] === 0x23 && bytes[1] === 0x3f) return "hdr";
    if (bytes[0] === 0x76 && bytes[1] === 0x2f && bytes[2] === 0x31 && bytes[3] === 0x01) return "exr";
    return null;
}

/** A Radiance `.hdr` (RGBE, run-length encoded or flat). */
export function decodeHdr(bytes: Uint8Array): FloatImage {
    const ascii = new TextDecoder("latin1");
    let at = 0;
    const line = () => {
        const from = at;
        while (at < bytes.length && bytes[at] !== 10) at++;
        return ascii.decode(bytes.subarray(from, at++)).trim();
    };
    for (;;) {
        if (at >= bytes.length) throw new Error("HDR: no size in its header");
        const l = line();
        if (l === "") break;
        if (l.startsWith("FORMAT=") && l !== "FORMAT=32-bit_rle_rgbe") throw new Error(`HDR: ${l} is not read, only 32-bit_rle_rgbe`);
    }
    const size = /^([-+])Y (\d+) ([-+])X (\d+)/.exec(line());
    if (!size) throw new Error("HDR: an orientation that isn't rows of columns");
    const height = Number(size[2]), width = Number(size[4]);
    const data = new Float32Array(width * height * 4);
    const row = new Uint8Array(width * 4);
    const cut = () => new Error("HDR: cut short");
    for (let y = 0; y < height; y++) {
        if (width >= 8 && width < 32768 && bytes[at] === 2 && bytes[at + 1] === 2 && ((bytes[at + 2] << 8) | bytes[at + 3]) === width) {
            at += 4;
            for (let c = 0; c < 4; c++) {
                for (let x = 0; x < width; ) {
                    if (at >= bytes.length) throw cut();
                    const n = bytes[at++];
                    if (n === 0) throw new Error("HDR: a run of nothing");
                    if (n > 128) {
                        const v = bytes[at++];
                        for (let k = 128; k < n && x < width; k++) row[x++ * 4 + c] = v;
                    } else {
                        for (let k = 0; k < n && x < width; k++) row[x++ * 4 + c] = bytes[at++];
                    }
                }
            }
        } else {
            // Flat, or the old encoding, whose runs repeat the pixel before.
            let shift = 0;
            for (let x = 0; x < width; ) {
                if (at + 4 > bytes.length) throw cut();
                const r = bytes[at], g = bytes[at + 1], b = bytes[at + 2], e = bytes[at + 3];
                at += 4;
                if (r === 1 && g === 1 && b === 1 && x > 0) {
                    for (let k = e << shift; k > 0 && x < width; k--, x++) row.copyWithin(x * 4, (x - 1) * 4, x * 4);
                    shift += 8;
                } else {
                    row.set([r, g, b, e], x++ * 4);
                    shift = 0;
                }
            }
        }
        const ty = size[1] === "-" ? y : height - 1 - y;
        for (let x = 0; x < width; x++) {
            const e = row[x * 4 + 3];
            const k = e === 0 ? 0 : 2 ** (e - 136);
            const o = (ty * width + (size[3] === "+" ? x : width - 1 - x)) * 4;
            data[o] = row[x * 4] * k;
            data[o + 1] = row[x * 4 + 1] * k;
            data[o + 2] = row[x * 4 + 2] * k;
            data[o + 3] = 1;
        }
    }
    return { width, height, data };
}

/** The most a half float holds. */
const HALF_MAX = 65504;

/**
 * `image` with nothing in it that isn't an amount of light, in place: a renderer writes a sun as infinite, and a bad
 * pixel as NaN or below zero, and one of them would be in every sum over the picture.
 */
export function lightOnly(image: FloatImage): FloatImage {
    const { data } = image;
    let most = HALF_MAX;
    for (let i = 0; i < data.length; i++) if (data[i]! > most && data[i]! < Infinity) most = data[i]!;
    for (let i = 0; i < data.length; i++) {
        const v = data[i]!;
        if (!(v >= 0)) data[i] = 0;
        else if (v === Infinity) data[i] = most;
    }
    return image;
}

/** A half float's value. */
export function fromHalf(h: number): number {
    const s = h & 0x8000 ? -1 : 1, e = (h >> 10) & 31, m = h & 1023;
    if (e === 0) return s * m * 2 ** -24;
    if (e === 31) return m ? NaN : s * Infinity;
    return s * (1 + m / 1024) * 2 ** (e - 15);
}

const f32 = new Float32Array(1), u32 = new Uint32Array(f32.buffer);

/** `v` as a half float, held within its finite range. */
export function toHalf(v: number): number {
    if (v !== v) return 0;
    f32[0] = Math.max(-HALF_MAX, Math.min(HALF_MAX, v));
    const x = u32[0], s = (x >>> 16) & 0x8000, e = ((x >>> 23) & 255) - 112, m = x & 0x7fffff;
    if (e <= 0) return e < -10 ? s : s | ((((m | 0x800000) >> (13 - e)) + 1) >> 1);
    // A mantissa that rounds over carries into the exponent, as it should.
    return s + Math.min(0x7bff, ((e << 10) | (m >> 13)) + ((m >> 12) & 1));
}

/** At most `maxWidth` wide, box-filtered down by halves, as half floats a texture takes. */
export function halfRows(image: FloatImage, maxWidth: number): { width: number; height: number; data: Uint16Array } {
    let { width, height, data } = image;
    while (width > maxWidth) {
        const w = Math.max(1, width >> 1), h = Math.max(1, height >> 1);
        const next = new Float32Array(w * h * 4);
        for (let y = 0; y < h; y++) {
            const r0 = y * 2 * width, r1 = Math.min(y * 2 + 1, height - 1) * width;
            for (let x = 0; x < w; x++) {
                const x0 = x * 2, x1 = Math.min(x0 + 1, width - 1);
                for (let c = 0; c < 4; c++) {
                    next[(y * w + x) * 4 + c] = (data[(r0 + x0) * 4 + c] + data[(r0 + x1) * 4 + c] + data[(r1 + x0) * 4 + c] + data[(r1 + x1) * 4 + c]) / 4;
                }
            }
        }
        width = w;
        height = h;
        data = next;
    }
    const out = new Uint16Array(data.length);
    for (let i = 0; i < data.length; i++) out[i] = toHalf(data[i]);
    return { width, height, data: out };
}

/** Six cube faces (+X −X +Y −Y +Z −Z, as three's `CubeTexture` takes them) as one panorama, laid out as skies are sampled. */
export function panoramaOf(faces: readonly FloatImage[]): FloatImage {
    if (faces.length !== 6) throw new Error(`an environment has six faces, not ${faces.length}`);
    const height = Math.min(1024, faces[0].height * 2), width = height * 2;
    const data = new Float32Array(width * height * 4);
    for (let y = 0; y < height; y++) {
        const theta = ((y + 0.5) / height) * Math.PI;
        for (let x = 0; x < width; x++) {
            const phi = ((x + 0.5) / width - 0.5) * 2 * Math.PI;
            // three looks cube textures up with x turned around.
            const dx = -Math.sin(theta) * Math.cos(phi), dy = Math.cos(theta), dz = Math.sin(theta) * Math.sin(phi);
            const ax = Math.abs(dx), ay = Math.abs(dy), az = Math.abs(dz);
            let face: number, sc: number, tc: number, ma: number;
            if (ax >= ay && ax >= az) [face, sc, tc, ma] = dx > 0 ? [0, -dz, -dy, ax] : [1, dz, -dy, ax];
            else if (ay >= az) [face, sc, tc, ma] = dy > 0 ? [2, dx, dz, ay] : [3, dx, -dz, ay];
            else [face, sc, tc, ma] = dz > 0 ? [4, dx, -dy, az] : [5, -dx, -dy, az];
            const f = faces[face];
            const u = Math.max(0, Math.min(f.width - 1, ((sc / ma + 1) / 2) * f.width - 0.5));
            const v = Math.max(0, Math.min(f.height - 1, ((tc / ma + 1) / 2) * f.height - 0.5));
            const x0 = Math.floor(u), y0 = Math.floor(v), x1 = Math.min(x0 + 1, f.width - 1), y1 = Math.min(y0 + 1, f.height - 1);
            for (let c = 0; c < 4; c++) {
                const a = f.data[(y0 * f.width + x0) * 4 + c], b = f.data[(y0 * f.width + x1) * 4 + c];
                const d = f.data[(y1 * f.width + x0) * 4 + c], e = f.data[(y1 * f.width + x1) * 4 + c];
                const top = a + (b - a) * (u - x0), bottom = d + (e - d) * (u - x0);
                data[(y * width + x) * 4 + c] = top + (bottom - top) * (v - y0);
            }
        }
    }
    return { width, height, data };
}

/** sRGB bytes (a decoded picture) as linear light. */
export function linearOf(width: number, height: number, rgba: ArrayLike<number>): FloatImage {
    const table = Float32Array.from({ length: 256 }, (_, i) => (i / 255 <= 0.04045 ? i / 255 / 12.92 : ((i / 255 + 0.055) / 1.055) ** 2.4));
    const data = new Float32Array(width * height * 4);
    for (let i = 0; i < data.length; i += 4) {
        data[i] = table[rgba[i]];
        data[i + 1] = table[rgba[i + 1]];
        data[i + 2] = table[rgba[i + 2]];
        data[i + 3] = 1;
    }
    return { width, height, data };
}
