/** A block of one colour in UASTC: mode 8, the colour, and nothing for ETC1 to go by. */
function solidBlock([r, g, b, a]: readonly number[]): Uint8Array {
    let bits = 0x17n;
    [r, g, b, a].forEach((v, i) => (bits |= BigInt(v) << BigInt(5 + i * 8)));
    return Uint8Array.from({ length: 16 }, (_, i) => Number((bits >> BigInt(i * 8)) & 255n));
}

/** A KTX2 file whose first level is blocks of 4 × 4 px of these colours, `across` in a row; each level after it is one colour. */
export function ktx2Of(across: number, colors: readonly (readonly number[])[], smaller: readonly (readonly number[])[] = []): Uint8Array {
    const width = across * 4, height = (colors.length / across) * 4;
    const levels = [colors, ...smaller.map((c, i) => Array.from({ length: Math.ceil((width >> (i + 1)) / 4) * Math.ceil((height >> (i + 1)) / 4) }, () => c))]
        .map((blocks) => blocks.flatMap((c) => [...solidBlock(c)]));
    const table = 80, dfd = table + levels.length * 24, start = Math.ceil((dfd + 44) / 16) * 16;
    const out = new Uint8Array(start + levels.reduce((n, l) => n + l.length, 0)), dv = new DataView(out.buffer);
    out.set([0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a]);
    [0, 1, width, height, 0, 0, 1, levels.length, 0, dfd, 44, 0, 0].forEach((v, i) => dv.setUint32(12 + i * 4, v, true));
    let at = out.length;
    levels.forEach((l, i) => {
        at -= l.length;
        out.set(l, at);
        [at, l.length, l.length].forEach((v, k) => dv.setBigUint64(table + i * 24 + k * 8, BigInt(v), true));
    });
    // One sample of 128 bits, red to alpha, sRGB.
    [44, 0, 2 | (40 << 16)].forEach((v, i) => dv.setUint32(dfd + i * 4, v, true));
    out.set([166, 1, 2, 0, 3, 3, 0, 0, 16, 0, 0, 0, 0, 0, 0, 0, 0, 0, 127, 3, 0, 0, 0, 0, 0, 0, 0, 0, 255, 255, 255, 255], dfd + 12);
    return out;
}
