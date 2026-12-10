import fs from 'node:fs';
import zlib from 'node:zlib';

/** RGBA at (x, y) of an 8-bit RGBA PNG, as the renderer writes them. */
export function pixelOf(file: string, x: number, y: number): number[] {
    const b = fs.readFileSync(file);
    const width = b.readUInt32BE(16);
    const idat: Buffer[] = [];
    for (let at = 8; at < b.length;) {
        const length = b.readUInt32BE(at);
        if (b.toString('latin1', at + 4, at + 8) === 'IDAT') idat.push(b.subarray(at + 8, at + 8 + length));
        at += 12 + length;
    }
    const raw = zlib.inflateSync(Buffer.concat(idat));
    const stride = width * 4;
    let prev = Buffer.alloc(stride);
    let row = prev;
    for (let r = 0; r <= y; r++) {
        const filter = raw[r * (stride + 1)];
        const line = raw.subarray(r * (stride + 1) + 1, (r + 1) * (stride + 1));
        row = Buffer.alloc(stride);
        for (let i = 0; i < stride; i++) {
            const a = i >= 4 ? row[i - 4] : 0;
            const up = prev[i];
            const c = i >= 4 ? prev[i - 4] : 0;
            const p = a + up - c;
            const pa = Math.abs(p - a), pb = Math.abs(p - up), pc = Math.abs(p - c);
            const paeth = pa <= pb && pa <= pc ? a : pb <= pc ? up : c;
            row[i] = (line[i] + [0, a, up, (a + up) >> 1, paeth][filter]) & 0xff;
        }
        prev = row;
    }
    return [...row.subarray(x * 4, x * 4 + 4)];
}
