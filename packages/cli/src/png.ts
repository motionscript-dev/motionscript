import zlib from 'node:zlib';

export interface Rgba {
    width: number;
    height: number;
    /** `width * height * 4` bytes, rows top to bottom. */
    data: Uint8Array;
}

/** An 8-bit, non-interlaced RGB or RGBA PNG, as the renderer writes them. */
export function decodePng(bytes: Uint8Array): Rgba {
    const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const width = b.readUInt32BE(16);
    const height = b.readUInt32BE(20);
    const depth = b[24];
    const colour = b[25];
    if (depth !== 8 || (colour !== 2 && colour !== 6) || b[28] !== 0) throw new Error('Only 8-bit, non-interlaced RGB and RGBA PNGs are read.');
    const channels = colour === 6 ? 4 : 3;
    const idat: Buffer[] = [];
    for (let at = 8; at < b.length;) {
        const length = b.readUInt32BE(at);
        if (b.toString('latin1', at + 4, at + 8) === 'IDAT') idat.push(b.subarray(at + 8, at + 8 + length));
        at += 12 + length;
    }
    const raw = zlib.inflateSync(Buffer.concat(idat));
    const stride = width * channels;
    const data = new Uint8Array(width * height * 4);
    let prev = new Uint8Array(stride);
    for (let r = 0; r < height; r++) {
        const filter = raw[r * (stride + 1)];
        const line = raw.subarray(r * (stride + 1) + 1, (r + 1) * (stride + 1));
        const row = new Uint8Array(stride);
        for (let i = 0; i < stride; i++) {
            const a = i >= channels ? row[i - channels] : 0;
            const up = prev[i];
            const c = i >= channels ? prev[i - channels] : 0;
            let predicted = 0;
            if (filter === 1) predicted = a;
            else if (filter === 2) predicted = up;
            else if (filter === 3) predicted = (a + up) >> 1;
            else if (filter === 4) {
                const p = a + up - c;
                const pa = Math.abs(p - a), pb = Math.abs(p - up), pc = Math.abs(p - c);
                predicted = pa <= pb && pa <= pc ? a : pb <= pc ? up : c;
            }
            row[i] = (line[i] + predicted) & 0xff;
        }
        for (let x = 0; x < width; x++) {
            const o = (r * width + x) * 4;
            data[o] = row[x * channels];
            data[o + 1] = row[x * channels + 1];
            data[o + 2] = row[x * channels + 2];
            data[o + 3] = channels === 4 ? row[x * channels + 3] : 255;
        }
        prev = row;
    }
    return { width, height, data };
}
