// Draws the two masks view3d-material-stack paints with, public/scratches.png and public/smudges.png: greyscale,
// 1024 square, tileable, fixed seeds, so a rerun writes the same bytes.
//
//   node scripts/layer-pictures.mjs

import { writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";

const N = 1024;

function rng(seed) {
    let s = seed >>> 0;
    return () => {
        s = (s + 0x6d2b79f5) >>> 0;
        let t = s;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** Adds `v` at (x, y), wrapped, keeping the brighter. */
function plot(img, x, y, v) {
    const i = (((Math.round(y) % N) + N) % N) * N + (((Math.round(x) % N) + N) % N);
    img[i] = Math.max(img[i], v);
}

/** Scratches of a few widths, and chips where paint flaked off: what wears through at a rim. */
function scratches() {
    const img = new Float32Array(N * N);
    const r = rng(7);
    for (let k = 0; k < 500; k++) {
        let x = r() * N, y = r() * N;
        let a = r() * Math.PI * 2;
        const len = 30 + r() ** 2 * 300;
        const bright = 0.5 + r() * 0.5;
        const bend = (r() - 0.5) * 0.01;
        const width = 1 + Math.floor(r() ** 3 * 4);
        for (let t = 0; t < len; t += 0.5) {
            const fade = Math.sin((t / len) * Math.PI) ** 0.5;
            for (let o = 0; o < width; o++) plot(img, x + Math.cos(a + 1.57) * o, y + Math.sin(a + 1.57) * o, bright * fade);
            x += Math.cos(a) * 0.5;
            y += Math.sin(a) * 0.5;
            a += bend;
        }
    }
    for (let k = 0; k < 160; k++) {
        const cx = r() * N, cy = r() * N, rad = 3 + r() ** 2 * 22;
        const lobes = Array.from({ length: 5 }, () => r());
        for (let dy = -rad * 1.4; dy <= rad * 1.4; dy++) {
            for (let dx = -rad * 1.4; dx <= rad * 1.4; dx++) {
                const at = Math.atan2(dy, dx);
                const edge = rad * (0.75 + 0.25 * lobes.reduce((s, l, i) => s + Math.sin(at * (i + 2) + l * 6.28) / 5, 0) * 2);
                if (Math.hypot(dx, dy) < edge) plot(img, cx + dx, cy + dy, 1);
            }
        }
    }
    return img;
}

/** Fingerprint-like whorls of ridges, faded at their edges, and a few soft smears. */
function smudges() {
    const img = new Float32Array(N * N);
    const r = rng(11);
    const prints = Array.from({ length: 14 }, () => ({
        x: r() * N, y: r() * N, rx: 50 + r() * 40, ry: 70 + r() * 50, turn: r() * Math.PI, period: 5 + r() * 2, warp: 12 + r() * 16, strength: 0.6 + r() * 0.4,
    }));
    for (let y = 0; y < N; y++) {
        for (let x = 0; x < N; x++) {
            let v = 0;
            for (const p of prints) {
                let dx = x - p.x, dy = y - p.y;
                dx -= Math.round(dx / N) * N;
                dy -= Math.round(dy / N) * N;
                const c = Math.cos(p.turn), s = Math.sin(p.turn);
                const u = (dx * c + dy * s) / p.rx, w = (-dx * s + dy * c) / p.ry;
                const d = Math.hypot(u, w);
                if (d > 1.3) continue;
                const fall = Math.max(0, 1 - d * d) ** 1.5;
                const ridge = 0.5 + 0.5 * Math.sin((d * p.ry + (Math.sin(u * 3 + w * 2) + 0.6 * Math.sin(w * 5 - u * 2)) * p.warp * d) * (2 * Math.PI / p.period));
                v = Math.max(v, fall * (0.35 + 0.65 * ridge) * p.strength);
            }
            img[y * N + x] = v;
        }
    }
    return img;
}

function crc32(buf) {
    let c = ~0;
    for (const b of buf) {
        c ^= b;
        for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
    return ~c >>> 0;
}

function chunk(type, data) {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, "ascii");
    data.copy(out, 8);
    out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
    return out;
}

function png(img) {
    const raw = Buffer.alloc(N * (N + 1));
    for (let y = 0; y < N; y++) {
        raw[y * (N + 1)] = 0;
        for (let x = 0; x < N; x++) raw[y * (N + 1) + 1 + x] = Math.round(Math.min(1, Math.max(0, img[y * N + x])) * 255);
    }
    const head = Buffer.alloc(13);
    head.writeUInt32BE(N, 0);
    head.writeUInt32BE(N, 4);
    head[8] = 8;
    head[9] = 0;
    return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", head), chunk("IDAT", deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
}

const dir = new URL("../public/", import.meta.url);
writeFileSync(new URL("scratches.png", dir), png(scratches()));
writeFileSync(new URL("smudges.png", dir), png(smudges()));
