import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { FONTS_DIR } from './paths.js';

// The engine draws only what a manifest declares: an undeclared image draws nothing and an undeclared font shapes
// against a fallback face, both without an error. So the CLI declares every file in `public/` itself, and ships faces
// of its own so text renders with nothing declared.

export interface Manifest {
    image: Record<string, { src: string; width: number; height: number; sizeBytes: number }>;
    video: Record<string, { src: string; width: number; height: number; duration: number; sizeBytes: number }>;
    audio: Record<string, { src: string; duration: number; sizeBytes: number }>;
    font: Record<string, { src: string; fontFamily: string; fontWeight: number; sizeBytes: number }>;
    file: Record<string, { src: string; sizeBytes: number }>;
}

export interface ScannedAssets {
    manifest: Manifest;
    /** Bundled files by URL path, for the engine's `serve`. */
    serve: Record<string, string>;
    /** Files that could not be declared, and why. */
    skipped: Array<{ file: string; reason: string }>;
}

/** The family every text without one of its own is set in. */
export const DEFAULT_FAMILY = 'Inter';

const IMAGE = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.svg', '.bmp']);
const VIDEO = new Set(['.mp4', '.mov', '.webm', '.mkv', '.m4v']);
const AUDIO = new Set(['.mp3', '.wav', '.ogg', '.m4a', '.aac', '.flac', '.opus']);
const FONT = new Set(['.ttf', '.otf', '.woff', '.woff2']);
const FILE = new Set(['.glb', '.gltf', '.hdr', '.exr', '.bin', '.ktx2']);

/** Every extension a document may name as an asset. */
export const MEDIA_EXTENSIONS: ReadonlySet<string> = new Set([...IMAGE, ...VIDEO, ...AUDIO, ...FONT, ...FILE]);

const WEIGHTS: Record<string, number> = {
    thin: 100, hairline: 100, extralight: 200, ultralight: 200, light: 300, regular: 400, normal: 400, book: 400,
    medium: 500, semibold: 600, demibold: 600, bold: 700, extrabold: 800, ultrabold: 800, black: 900, heavy: 900,
};

const BUNDLED: Array<{ family: string; weight: number; file: string }> = [
    { family: 'Inter', weight: 400, file: 'inter/inter-400.ttf' },
    { family: 'Inter', weight: 500, file: 'inter/inter-500.ttf' },
    { family: 'Inter', weight: 700, file: 'inter/inter-700.ttf' },
    { family: 'JetBrains Mono', weight: 400, file: 'jetbrains-mono/jetbrains-mono-400.ttf' },
    { family: 'JetBrains Mono', weight: 700, file: 'jetbrains-mono/jetbrains-mono-700.ttf' },
];

export function scanAssets(publicDir: string, options: { ffprobe?: string | null } = {}): ScannedAssets {
    const manifest: Manifest = { image: {}, video: {}, audio: {}, font: {}, file: {} };
    const serve: Record<string, string> = {};
    const skipped: ScannedAssets['skipped'] = [];

    for (const face of BUNDLED) {
        const file = path.join(FONTS_DIR, face.file);
        const src = `/_motionscript/fonts/${path.basename(face.file)}`;
        serve[src] = file;
        manifest.font[`${face.family}@${face.weight}`] = { src, fontFamily: face.family, fontWeight: face.weight, sizeBytes: fs.statSync(file).size };
    }

    for (const rel of listFiles(publicDir)) {
        const file = path.join(publicDir, rel);
        const src = rel.split(path.sep).join('/');
        const ext = path.extname(rel).toLowerCase();
        const sizeBytes = fs.statSync(file).size;
        if (IMAGE.has(ext)) {
            const size = imageSize(file, ext);
            if (size) manifest.image[src] = { src, ...size, sizeBytes };
            else skipped.push({ file: src, reason: 'its size could not be read from the file' });
        } else if (VIDEO.has(ext) || AUDIO.has(ext)) {
            const probed = options.ffprobe ? probeMedia(options.ffprobe, file) : null;
            if (!probed) {
                skipped.push({ file: src, reason: options.ffprobe ? 'ffprobe could not read it' : 'video and audio need ffprobe (run `motionscript doctor`)' });
            } else if (VIDEO.has(ext) && probed.width && probed.height) {
                manifest.video[src] = { src, width: probed.width, height: probed.height, duration: probed.duration, sizeBytes };
            } else {
                manifest.audio[src] = { src, duration: probed.duration, sizeBytes };
            }
        } else if (FONT.has(ext)) {
            const face = faceOf(path.basename(rel, path.extname(rel)));
            manifest.font[`${face.family}@${face.weight}`] = { src, fontFamily: face.family, fontWeight: face.weight, sizeBytes };
        } else if (FILE.has(ext)) {
            manifest.file[src] = { src, sizeBytes };
        }
    }
    return { manifest, serve, skipped };
}

/** `Playfair Display-Bold` or `PlayfairDisplay-700` → family and weight; a file without a weight is 400. */
export function faceOf(name: string): { family: string; weight: number } {
    const upright = name.replace(/[-_ ]?italic$/i, '');
    const match = /^(.*?)[-_ ]((?:extra|ultra|semi|demi)?[a-z]+|\d{3})$/i.exec(upright);
    if (match) {
        const word = match[2].toLowerCase();
        const weight = /^\d{3}$/.test(word) ? Number(word) : WEIGHTS[word];
        if (weight) return { family: match[1].trim(), weight };
    }
    return { family: upright.trim(), weight: 400 };
}

function listFiles(dir: string, prefix = ''): string[] {
    if (!fs.existsSync(dir)) return [];
    const out: string[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name.startsWith('.')) continue;
        const rel = prefix ? path.join(prefix, entry.name) : entry.name;
        if (entry.isDirectory()) out.push(...listFiles(path.join(dir, entry.name), rel));
        else if (entry.isFile()) out.push(rel);
    }
    return out;
}

function probeMedia(ffprobe: string, file: string): { duration: number; width?: number; height?: number } | null {
    const result = spawnSync(ffprobe, ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,width,height', '-of', 'json', file], { encoding: 'utf8' });
    if (result.error || result.status !== 0) return null;
    try {
        const json = JSON.parse(result.stdout) as { format?: { duration?: string }; streams?: Array<{ codec_type?: string; width?: number; height?: number }> };
        const duration = Number(json.format?.duration);
        if (!Number.isFinite(duration)) return null;
        const video = json.streams?.find((s) => s.codec_type === 'video' && s.width && s.height);
        return { duration, ...(video && { width: video.width, height: video.height }) };
    } catch {
        return null;
    }
}

/** Width and height from the file's header, without decoding it. */
export function imageSize(file: string, ext: string): { width: number; height: number } | null {
    const bytes = fs.readFileSync(file);
    try {
        switch (ext) {
            case '.png':
                return bytes.readUInt32BE(0) === 0x89504e47 ? { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) } : null;
            case '.gif':
                return bytes.toString('ascii', 0, 3) === 'GIF' ? { width: bytes.readUInt16LE(6), height: bytes.readUInt16LE(8) } : null;
            case '.bmp':
                return bytes.toString('ascii', 0, 2) === 'BM' ? { width: bytes.readInt32LE(18), height: Math.abs(bytes.readInt32LE(22)) } : null;
            case '.jpg':
            case '.jpeg':
                return jpegSize(bytes);
            case '.webp':
                return webpSize(bytes);
            case '.svg':
                return svgSize(bytes.toString('utf8'));
            case '.avif':
                return avifSize(bytes);
            default:
                return null;
        }
    } catch {
        return null;
    }
}

function jpegSize(b: Buffer): { width: number; height: number } | null {
    if (b[0] !== 0xff || b[1] !== 0xd8) return null;
    let i = 2;
    while (i + 9 < b.length) {
        if (b[i] !== 0xff) return null;
        const marker = b[i + 1];
        const length = b.readUInt16BE(i + 2);
        // Start-of-frame markers carry the size; DHT (C4), JPG (C8) and DAC (CC) share the range and do not.
        if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
            return { height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7) };
        }
        i += 2 + length;
    }
    return null;
}

function webpSize(b: Buffer): { width: number; height: number } | null {
    if (b.toString('ascii', 0, 4) !== 'RIFF' || b.toString('ascii', 8, 12) !== 'WEBP') return null;
    const chunk = b.toString('ascii', 12, 16);
    if (chunk === 'VP8 ') return { width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
    if (chunk === 'VP8L') {
        const bits = b.readUInt32LE(21);
        return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
    }
    if (chunk === 'VP8X') return { width: b.readUIntLE(24, 3) + 1, height: b.readUIntLE(27, 3) + 1 };
    return null;
}

function avifSize(b: Buffer): { width: number; height: number } | null {
    const at = b.indexOf('ispe', 0, 'ascii');
    return at > 0 ? { width: b.readUInt32BE(at + 8), height: b.readUInt32BE(at + 12) } : null;
}

function svgSize(text: string): { width: number; height: number } | null {
    const tag = /<svg\b[^>]*>/i.exec(text)?.[0];
    if (!tag) return null;
    const attr = (name: string) => new RegExp(`\\b${name}\\s*=\\s*["']\\s*([\\d.]+)(?:px)?\\s*["']`, 'i').exec(tag)?.[1];
    const width = Number(attr('width'));
    const height = Number(attr('height'));
    if (width > 0 && height > 0) return { width, height };
    const box = /\bviewBox\s*=\s*["']\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)\s*["']/i.exec(tag);
    return box ? { width: Number(box[1]), height: Number(box[2]) } : null;
}
