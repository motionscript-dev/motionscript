import { describe, expect, it } from "vitest";

import { decodeExr } from "../exr";
import { decodeHdr, type FloatImage, floatKind, fromHalf, halfRows, panoramaOf, toHalf } from "../hdr";

const ascii = (s: string) => new TextEncoder().encode(s);
/** zlib, as `DecompressionStream("deflate")` undoes it. */
const deflate = async (raw: Uint8Array) =>
    new Uint8Array(await new Response(new Blob([raw as BlobPart]).stream().pipeThrough(new CompressionStream("deflate"))).arrayBuffer());
const join = (...parts: Uint8Array[]) => Uint8Array.from(parts.flatMap((p) => [...p]));

describe("half floats", () => {
    it("come back as they went, held within their range", () => {
        for (const v of [0, 1, -2.5, 0.333251953125, 65504, 6.103515625e-5, 5.960464477539063e-8]) expect(fromHalf(toHalf(v))).toBe(v);
        expect(fromHalf(toHalf(1e9))).toBe(65504);
        expect(toHalf(NaN)).toBe(0);
        expect(fromHalf(toHalf(0.1))).toBeCloseTo(0.1, 4);
    });
});

describe("decodeHdr", () => {
    const head = (w: number, h: number) => ascii(`#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y ${h} +X ${w}\n`);

    it("reads run-length encoded rows", () => {
        // Eight pixels of (1, 0.5, 0.25): mantissas 128, 64, 32 at exponent 129, as runs, but for one literal run.
        const file = join(head(8, 1), Uint8Array.from([2, 2, 0, 8, 136, 128, 8, 64, 64, 64, 64, 64, 64, 64, 64, 136, 32, 136, 129]));
        expect(floatKind(file)).toBe("hdr");
        const image = decodeHdr(file);
        expect([image.width, image.height]).toEqual([8, 1]);
        expect([...image.data.subarray(28, 32)]).toEqual([1, 0.5, 0.25, 1]);
    });

    it("reads flat rows, and the old encoding's runs", () => {
        const file = join(head(3, 1), Uint8Array.from([128, 128, 128, 130, 1, 1, 1, 2]));
        expect([...decodeHdr(file).data]).toEqual([2, 2, 2, 1, 2, 2, 2, 1, 2, 2, 2, 1]);
    });

    it("says what it can't read", () => {
        expect(() => decodeHdr(join(head(8, 1), Uint8Array.from([2, 2, 0, 8, 136])))).toThrow("cut short");
        expect(() => decodeHdr(ascii("#?RADIANCE\nFORMAT=32-bit_rle_xyze\n\n-Y 1 +X 1\n"))).toThrow("32-bit_rle_xyze");
    });
});

/** A scanline EXR of B, G and R. `pack` compresses one block of rows. */
async function exr(w: number, h: number, type: 1 | 2, compression: number, lines: number, pack: (block: Uint8Array) => Uint8Array | Promise<Uint8Array>, value: (x: number, y: number, c: number) => number): Promise<Uint8Array> {
    const out: number[] = [0x76, 0x2f, 0x31, 0x01, 2, 0, 0, 0];
    const i32 = (...v: number[]) => new Uint8Array(Int32Array.from(v).buffer);
    const attribute = (name: string, kind: string, data: Uint8Array) => out.push(...ascii(`${name}\0${kind}\0`), ...i32(data.length), ...data);
    attribute("channels", "chlist", join(...["B", "G", "R"].map((c) => join(ascii(`${c}\0`), i32(type, 0, 1, 1))), Uint8Array.of(0)));
    attribute("compression", "compression", Uint8Array.of(compression));
    attribute("dataWindow", "box2i", i32(0, 0, w - 1, h - 1));
    out.push(0);
    const size = type === 1 ? 2 : 4;
    const blocks = await Promise.all(Array.from({ length: Math.ceil(h / lines) }, async (_, b) => {
        const rows = Math.min(lines, h - b * lines);
        const raw = new Uint8Array(rows * 3 * w * size), dv = new DataView(raw.buffer);
        let p = 0;
        for (let y = 0; y < rows; y++) for (const c of [2, 1, 0]) for (let x = 0; x < w; x++, p += size) {
            const v = value(x, b * lines + y, c);
            if (type === 1) dv.setUint16(p, toHalf(v), true);
            else dv.setFloat32(p, v, true);
        }
        const packed = await pack(raw);
        return join(i32(b * lines), i32(Math.min(packed.length, raw.length)), packed.length < raw.length ? packed : raw);
    }));
    let at = out.length + blocks.length * 8;
    for (const b of blocks) {
        out.push(...new Uint8Array(BigUint64Array.of(BigInt(at)).buffer));
        at += b.length;
    }
    return join(Uint8Array.from(out), ...blocks);
}

/** Even bytes first, then differences, as RLE and ZIP store them. */
function delta(raw: Uint8Array): Uint8Array {
    const half = (raw.length + 1) >> 1, out = new Uint8Array(raw.length);
    raw.forEach((v, i) => { out[i & 1 ? half + (i >> 1) : i >> 1] = v; });
    for (let i = out.length - 1; i > 0; i--) out[i] = (out[i] - out[i - 1] + 128) & 255;
    return out;
}

function rle(raw: Uint8Array): Uint8Array {
    const out: number[] = [];
    for (let i = 0; i < raw.length; ) {
        let n = 1;
        while (n < 128 && i + n < raw.length && raw[i + n] === raw[i]) n++;
        if (n >= 3) out.push(n - 1, raw[i]);
        else {
            n = 1;
            while (n < 127 && i + n < raw.length && !(raw[i + n] === raw[i + n + 1] && raw[i + n] === raw[i + n + 2])) n++;
            out.push(256 - n, ...raw.subarray(i, i + n));
        }
        i += n;
    }
    return Uint8Array.from(out);
}

/** Each channel's bytes apart, as differences, floats without their last. */
function pxr24(type: 1 | 2, w: number) {
    return (raw: Uint8Array): Promise<Uint8Array> => {
        const dv = new DataView(raw.buffer), size = type === 1 ? 2 : 4, n = type === 1 ? 2 : 3;
        const out: number[] = [];
        for (let row = 0; row < raw.length; row += w * size) {
            let last = 0;
            const planes: number[][] = Array.from({ length: n }, () => []);
            for (let x = 0; x < w; x++) {
                const v = type === 1 ? dv.getUint16(row + x * 2, true) : dv.getUint32(row + x * 4, true) >>> 8;
                const d = (v - last) >>> 0;
                last = v;
                for (let k = 0; k < n; k++) planes[k].push((d >>> (8 * (n - 1 - k))) & 255);
            }
            out.push(...planes.flat());
        }
        return deflate(Uint8Array.from(out));
    };
}

describe("decodeExr", () => {
    const value = (x: number, y: number, c: number) => [x * 0.25, y < 20 ? 8 : 0.5, (x + y) / 4][c];
    const expectPicture = (image: FloatImage) => {
        for (const [x, y] of [[0, 0], [12, 0], [5, 19], [5, 20], [12, 33]]) {
            const o = (y * image.width + x) * 4;
            expect([...image.data.subarray(o, o + 4)]).toEqual([value(x, y, 0), value(x, y, 1), value(x, y, 2), 1]);
        }
    };
    const zip = (raw: Uint8Array) => deflate(delta(raw));

    it.each([
        ["none", 0, 1, (r: Uint8Array) => r],
        ["RLE", 1, 1, (r: Uint8Array) => rle(delta(r))],
        ["ZIPS", 2, 1, zip],
        ["ZIP", 3, 16, zip],
    ] as const)("reads %s, halves and floats", async (_, compression, lines, pack) => {
        for (const type of [1, 2] as const) expectPicture(await decodeExr(await exr(13, 34, type, compression, lines, pack, value)));
    });

    it("reads PXR24", async () => {
        for (const type of [1, 2] as const) expectPicture(await decodeExr(await exr(13, 34, type, 5, 16, pxr24(type, 13), value)));
    });

    it("names a compression it doesn't read", async () => {
        await expect(decodeExr(await exr(2, 2, 1, 8, 32, (r) => r, value))).rejects.toThrow("DWAA");
    });
});

describe("panoramas", () => {
    const face = (r: number, g: number, b: number): FloatImage => ({ width: 2, height: 2, data: Float32Array.from({ length: 16 }, (_, i) => [r, g, b, 1][i % 4]) });
    const at = (p: FloatImage, x: number, y: number) => [...p.data.subarray((y * p.width + x) * 4, (y * p.width + x) * 4 + 3)];

    it("puts cube faces where three shows them", () => {
        // +X −X +Y −Y +Z −Z
        const p = panoramaOf([face(1, 0, 0), face(0, 1, 0), face(0, 0, 1), face(1, 1, 0), face(1, 0, 1), face(0, 1, 1)]);
        expect([p.width, p.height]).toEqual([8, 4]);
        // u is atan2(z, x): the middle looks down +X, where three shows the −X face.
        expect(at(p, 4, 1)).toEqual([0, 1, 0]);
        expect(at(p, 0, 1)).toEqual([1, 0, 0]);
        expect(at(p, 6, 1)).toEqual([1, 0, 1]);
        expect(at(p, 2, 1)).toEqual([0, 1, 1]);
        expect(at(p, 3, 0)).toEqual([0, 0, 1]);
        expect(at(p, 3, 3)).toEqual([1, 1, 0]);
        expect(() => panoramaOf([face(1, 1, 1)])).toThrow("six faces");
    });

    it("are halved until they fit", () => {
        const wide: FloatImage = { width: 4, height: 2, data: Float32Array.from({ length: 32 }, (_, i) => (i % 4 === 3 ? 1 : Math.floor(i / 4) % 2)) };
        const half = halfRows(wide, 2);
        expect([half.width, half.height]).toEqual([2, 1]);
        expect([...half.data].map(fromHalf)).toEqual([0.5, 0.5, 0.5, 1, 0.5, 0.5, 0.5, 1]);
    });
});
