// OpenEXR: single-part scanline files with half, float or uint channels, uncompressed or RLE, ZIPS, ZIP, PIZ or PXR24.
// PIZ follows OpenEXR's own (ImfPizCompressor, ImfHuf, ImfWav; BSD-3-Clause, see NOTICE).

import { fromHalf, type FloatImage } from "./hdr";

const COMPRESSION = ["none", "RLE", "ZIPS", "ZIP", "PIZ", "PXR24", "B44", "B44A", "DWAA", "DWAB"];
const LINES = [1, 1, 1, 16, 32, 16, 32, 32, 32, 256];

interface Channel {
    /** Where it goes in RGBA, `undefined` for one that isn't a colour. */
    slot: number | undefined;
    /** 0 uint, 1 half, 2 float. */
    type: number;
    bytes: number;
}

async function inflate(bytes: Uint8Array): Promise<Uint8Array> {
    const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream("deflate"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** RLE and ZIP keep bytes as differences, the even ones first. */
function undelta(src: Uint8Array): Uint8Array {
    for (let i = 1; i < src.length; i++) src[i] = (src[i - 1] + src[i] - 128) & 255;
    const out = new Uint8Array(src.length), half = (src.length + 1) >> 1;
    for (let i = 0; i < out.length; i++) out[i] = src[i & 1 ? half + (i >> 1) : i >> 1];
    return out;
}

function unrle(src: Uint8Array, size: number): Uint8Array {
    const out = new Uint8Array(size);
    let o = 0;
    for (let i = 0; i < src.length && o < size; ) {
        const n = (src[i++] << 24) >> 24;
        if (n < 0) {
            out.set(src.subarray(i, i - n), o);
            o -= n;
            i -= n;
        } else {
            out.fill(src[i++], o, o + n + 1);
            o += n + 1;
        }
    }
    return out;
}

/** An `.exr` image. */
export async function decodeExr(bytes: Uint8Array): Promise<FloatImage> {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const version = view.getUint32(4, true);
    if (version & 0x200) throw new Error("EXR: tiled files are not read; save it as scanlines");
    if (version & 0x1800) throw new Error("EXR: deep and multi-part files are not read");
    const utf8 = new TextDecoder();
    let at = 8;
    const text = () => {
        const from = at;
        while (bytes[at] !== 0) if (at++ >= bytes.length) throw new Error("EXR: cut short");
        return utf8.decode(bytes.subarray(from, at++));
    };
    let compression = 0;
    const channels: Channel[] = [];
    const window = [0, 0, 0, 0];
    for (;;) {
        const name = text();
        if (name === "") break;
        text();
        const end = at + 4 + view.getInt32(at, true);
        at += 4;
        if (name === "compression") compression = bytes[at];
        else if (name === "dataWindow") for (let i = 0; i < 4; i++) window[i] = view.getInt32(at + i * 4, true);
        else if (name === "channels") {
            while (bytes[at] !== 0) {
                const channel = text();
                const type = view.getInt32(at, true);
                if (view.getInt32(at + 8, true) !== 1 || view.getInt32(at + 12, true) !== 1) throw new Error(`EXR: channel ${channel} is subsampled, which is not read`);
                channels.push({ slot: { R: 0, G: 1, B: 2, A: 3 }[channel.split(".").pop()!], type, bytes: type === 1 ? 2 : 4 });
                at += 16;
            }
        }
        at = end;
    }
    if (compression > 5) throw new Error(`EXR: ${COMPRESSION[compression] ?? compression} compression is not read; save it as ZIP or PIZ`);
    if (!channels.length) throw new Error("EXR: no channels");
    const width = window[2] - window[0] + 1, height = window[3] - window[1] + 1;
    const lines = LINES[compression];
    const offsets = Array.from({ length: Math.ceil(height / lines) }, (_, i) => Number(view.getBigUint64(at + i * 8, true)));
    const rowBytes = channels.reduce((n, c) => n + c.bytes * width, 0);
    const grey = !channels.some((c) => c.slot === 0);
    if (grey) channels[0].slot = 0;
    const data = new Float32Array(width * height * 4);
    for (let i = 3; i < data.length; i += 4) data[i] = 1;

    await Promise.all(offsets.map(async (offset) => {
        const y0 = view.getInt32(offset, true) - window[1], size = view.getInt32(offset + 4, true);
        const rows = Math.min(lines, height - y0);
        const raw = bytes.subarray(offset + 8, offset + 8 + size);
        const full = rowBytes * rows;
        let block = raw;
        // A block that would not shrink is stored as it is.
        if (size < full) {
            if (compression === 1) block = undelta(unrle(raw, full));
            else if (compression === 2 || compression === 3) block = undelta(await inflate(raw));
            else if (compression === 4) block = unpiz(raw, channels, width, rows, full);
            else if (compression === 5) block = unpxr24(await inflate(raw), channels, width, rows, full);
        }
        const dv = new DataView(block.buffer, block.byteOffset, block.byteLength);
        let p = 0;
        for (let y = 0; y < rows; y++) {
            for (const c of channels) {
                for (let x = 0; x < width; x++, p += c.bytes) {
                    if (c.slot === undefined) continue;
                    const v = c.type === 1 ? fromHalf(dv.getUint16(p, true)) : c.type === 2 ? dv.getFloat32(p, true) : dv.getUint32(p, true);
                    const o = ((y0 + y) * width + x) * 4;
                    data[o + c.slot] = v;
                    if (grey && c.slot === 0) data[o + 1] = data[o + 2] = v;
                }
            }
        }
    }));
    return { width, height, data };
}

/** PXR24: each channel's bytes apart, as differences, floats cut to 24 bits. */
function unpxr24(src: Uint8Array, channels: readonly Channel[], width: number, rows: number, size: number): Uint8Array {
    const out = new Uint8Array(size), dv = new DataView(out.buffer);
    let s = 0, o = 0;
    for (let y = 0; y < rows; y++) {
        for (const c of channels) {
            const n = c.type === 1 ? 2 : c.type === 2 ? 3 : 4;
            let pixel = 0;
            for (let x = 0; x < width; x++, o += c.bytes) {
                let diff = 0;
                for (let k = 0; k < n; k++) diff = (diff << 8) | src[s + k * width + x];
                pixel = (pixel + (n === 3 ? diff << 8 : diff)) >>> 0;
                if (n === 2) dv.setUint16(o, pixel & 0xffff, true);
                else dv.setUint32(o, pixel, true);
            }
            s += n * width;
        }
    }
    return out;
}

const HUF_SYMBOLS = 65537, HUF_BITS = 14;

function unpiz(src: Uint8Array, channels: readonly Channel[], width: number, rows: number, size: number): Uint8Array {
    const dv = new DataView(src.buffer, src.byteOffset, src.byteLength);
    const bitmap = new Uint8Array(8192);
    const min = dv.getUint16(0, true), max = dv.getUint16(2, true);
    let at = 4;
    if (min <= max) {
        bitmap.set(src.subarray(at, at + max - min + 1), min);
        at += max - min + 1;
    }
    const lut = new Uint16Array(65536);
    let used = 0;
    for (let i = 0; i < 65536; i++) if (i === 0 || bitmap[i >> 3] & (1 << (i & 7))) lut[used++] = i;
    const length = dv.getInt32(at, true);
    const words = new Uint16Array(size / 2);
    unhuf(src.subarray(at + 4, at + 4 + length), words);

    // Each channel's samples lie together, a float as two of them.
    let start = 0;
    const starts = channels.map((c) => {
        const from = start;
        start += width * rows * (c.bytes / 2);
        return from;
    });
    channels.forEach((c, i) => {
        const parts = c.bytes / 2;
        for (let j = 0; j < parts; j++) unwave(words, starts[i] + j, width, parts, rows, width * parts, used - 1);
    });
    const out = new Uint8Array(size), odv = new DataView(out.buffer);
    let o = 0;
    for (let y = 0; y < rows; y++) {
        channels.forEach((c, i) => {
            const run = width * (c.bytes / 2);
            for (let k = 0; k < run; k++, o += 2) odv.setUint16(o, lut[words[starts[i] + y * run + k]], true);
        });
    }
    return out;
}

/** Undoes the wavelet over `nx` × `ny` samples `ox`, `oy` apart, from `j` (ImfWav `wav2Decode`). */
function unwave(b: Uint16Array, j: number, nx: number, ox: number, ny: number, oy: number, mx: number): void {
    const small = mx < 1 << 14;
    const n = Math.min(nx, ny);
    let p = 1;
    while (p <= n) p <<= 1;
    p >>= 1;
    let p2 = p;
    p >>= 1;
    let r0 = 0, r1 = 0;
    const dec = (l: number, h: number) => {
        if (small) {
            const hs = (h << 16) >> 16;
            const a = ((l << 16) >> 16) + (hs & 1) + (hs >> 1);
            r0 = a & 0xffff;
            r1 = (a - hs) & 0xffff;
        } else {
            r1 = (l - (h >> 1)) & 0xffff;
            r0 = (h + r1 - 0x8000) & 0xffff;
        }
    };
    while (p >= 1) {
        const oy1 = oy * p, oy2 = oy * p2, ox1 = ox * p, ox2 = ox * p2;
        let py = j;
        for (const ey = j + oy * (ny - p2); py <= ey; py += oy2) {
            let px = py;
            for (const ex = py + ox * (nx - p2); px <= ex; px += ox2) {
                const p01 = px + ox1, p10 = px + oy1, p11 = p10 + ox1;
                dec(b[px], b[p10]);
                const i00 = r0, i10 = r1;
                dec(b[p01], b[p11]);
                const i01 = r0, i11 = r1;
                dec(i00, i01);
                b[px] = r0;
                b[p01] = r1;
                dec(i10, i11);
                b[p10] = r0;
                b[p11] = r1;
            }
            if (nx & p) {
                dec(b[px], b[px + oy1]);
                b[px] = r0;
                b[px + oy1] = r1;
            }
        }
        if (ny & p) {
            let px = py;
            for (const ex = py + ox * (nx - p2); px <= ex; px += ox2) {
                dec(b[px], b[px + ox1]);
                b[px] = r0;
                b[px + ox1] = r1;
            }
        }
        p2 = p;
        p >>= 1;
    }
}

/** Undoes the Huffman coding (ImfHuf `hufUncompress`). */
function unhuf(src: Uint8Array, out: Uint16Array): void {
    const dv = new DataView(src.buffer, src.byteOffset, src.byteLength);
    const first = dv.getUint32(0, true), last = dv.getUint32(4, true), nBits = dv.getUint32(12, true);
    let at = 20, held = 0, count = 0;
    const bits = (n: number) => {
        while (count < n) {
            held = (held << 8) | src[at++];
            count += 8;
        }
        count -= n;
        const v = held >> count;
        held &= (1 << count) - 1;
        return v;
    };
    // The code lengths, runs of unused symbols packed.
    const lengths = new Uint8Array(HUF_SYMBOLS);
    for (let i = first; i <= last; ) {
        const l = bits(6);
        if (l === 63) i += bits(8) + 6;
        else if (l >= 59) i += l - 57;
        else lengths[i++] = l;
    }
    // Canonical codes, up to 58 bits long. Short ones by table, long ones listed under their first bits.
    const next = new Array<bigint>(59).fill(0n);
    for (const l of lengths) next[l]++;
    let code = 0n;
    for (let l = 58; l > 0; l--) {
        const n = (code + next[l]) >> 1n;
        next[l] = code;
        code = n;
    }
    const symbols = new Int32Array(1 << HUF_BITS).fill(-1);
    const sizes = new Uint8Array(1 << HUF_BITS);
    const long = new Map<number, { symbol: number; length: number; rest: bigint }[]>();
    for (let i = first; i <= last; i++) {
        const l = lengths[i];
        if (l === 0) continue;
        const k = next[l]++;
        if (l > HUF_BITS) {
            const more = BigInt(l - HUF_BITS), key = Number(k >> more);
            const list = long.get(key) ?? [];
            list.push({ symbol: i, length: l, rest: k & ((1n << more) - 1n) });
            long.set(key, list);
        } else {
            const from = Number(k) << (HUF_BITS - l), to = from + (1 << (HUF_BITS - l));
            symbols.fill(i, from, to);
            sizes.fill(l, from, to);
        }
    }
    const data = src.subarray(at);
    const peek = (from: number, n: number) => {
        let v = 0n;
        for (let k = from; k < from + n; k++) v = (v << 1n) | BigInt(k < nBits ? (data[k >> 3] >> (7 - (k & 7))) & 1 : 0);
        return v;
    };
    let pos = 0, o = 0;
    while (pos < nBits && o < out.length) {
        const byte = pos >> 3;
        const w = ((((data[byte] ?? 0) << 16) | ((data[byte + 1] ?? 0) << 8) | (data[byte + 2] ?? 0)) >> (10 - (pos & 7))) & ((1 << HUF_BITS) - 1);
        let symbol = symbols[w], length = sizes[w];
        if (symbol < 0) {
            const found = long.get(w)?.find((e) => peek(pos + HUF_BITS, e.length - HUF_BITS) === e.rest);
            if (!found) throw new Error("EXR: broken PIZ data");
            symbol = found.symbol;
            length = found.length;
        }
        pos += length;
        // The last symbol stands for a run of the value before it.
        if (symbol !== last) out[o++] = symbol;
        else {
            if (o === 0) throw new Error("EXR: broken PIZ data");
            const run = Number(peek(pos, 8));
            pos += 8;
            out.fill(out[o - 1], o, o + run);
            o += run;
        }
    }
}
