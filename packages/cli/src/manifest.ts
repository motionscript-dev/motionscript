import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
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

const IMAGE = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.svg', '.bmp', '.ktx2']);
const VIDEO = new Set(['.mp4', '.mov', '.webm', '.mkv', '.m4v']);
const AUDIO = new Set(['.mp3', '.wav', '.ogg', '.m4a', '.aac', '.flac', '.opus']);
const FONT = new Set(['.ttf', '.otf', '.woff', '.woff2']);
const FILE = new Set(['.glb', '.gltf', '.hdr', '.exr', '.bin', '.ktx2', '.csv', '.tsv', '.json', '.txt', '.cif', '.pdb', '.sdf']);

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

/**
 * `fontCache` adds families kept outside the project (`font-cache.ts`), served from there and declared under the
 * family asked for; the project's own faces win.
 */
export function scanAssets(publicDir: string, options: { ffprobe?: string | null; fontCache?: ReadonlyArray<{ family: string; dir: string }> } = {}): ScannedAssets {
    const manifest: Manifest = { image: {}, video: {}, audio: {}, font: {}, file: {} };
    const serve: Record<string, string> = {};
    const skipped: ScannedAssets['skipped'] = [];

    for (const face of BUNDLED) {
        const file = path.join(FONTS_DIR, face.file);
        const src = `/_motionscript/fonts/${path.basename(face.file)}`;
        serve[src] = file;
        manifest.font[`${face.family}@${face.weight}`] = { src, fontFamily: face.family, fontWeight: face.weight, sizeBytes: fs.statSync(file).size };
    }

    // A face is also declared under the family its file name says and under the family without a static
    // instance's style words, once every file has had its own: an alias never replaces another file's face.
    const aliases: Array<[string, Manifest['font'][string]]> = [];
    for (const rel of listFiles(publicDir)) {
        const file = path.join(publicDir, rel);
        const src = rel.split(path.sep).join('/');
        const ext = path.extname(rel).toLowerCase();
        const sizeBytes = fs.statSync(file).size;
        if (FONT.has(ext)) {
            const named = faceOf(path.basename(rel, path.extname(rel)));
            const read = readFontFace(file);
            const face = { family: read?.family ?? named.family, weight: read?.weight ?? named.weight, italic: named.italic || Boolean(read?.italic) };
            manifest.font[fontKey(face)] = { src, fontFamily: face.family, fontWeight: face.weight, sizeBytes };
            for (const family of new Set([baseFamily(face.family), named.family])) {
                if (family && family !== face.family) aliases.push([fontKey({ ...face, family }), { src, fontFamily: family, fontWeight: face.weight, sizeBytes }]);
            }
        } else {
            const reason = declareMedia(manifest, src, src, file, options.ffprobe);
            if (reason) skipped.push({ file: src, reason });
        }
    }
    for (const [n, cached] of (options.fontCache ?? []).entries()) {
        for (const name of fs.readdirSync(cached.dir).filter((f) => FONT.has(path.extname(f).toLowerCase())).sort()) {
            const file = path.join(cached.dir, name);
            const named = faceOf(path.basename(name, path.extname(name)));
            const read = readFontFace(file);
            const face = { family: read?.family ?? cached.family, weight: read?.weight ?? named.weight, italic: named.italic || Boolean(read?.italic) };
            const src = `/_motionscript/font-cache/${n}/${fontKey(face).replace(/[^a-z0-9]+/gi, '-')}${path.extname(name).toLowerCase()}`;
            serve[src] = file;
            const sizeBytes = fs.statSync(file).size;
            for (const family of new Set([face.family, cached.family])) {
                aliases.push([fontKey({ ...face, family }), { src, fontFamily: family, fontWeight: face.weight, sizeBytes }]);
            }
        }
    }
    for (const [key, face] of aliases) manifest.font[key] ??= face;
    return { manifest, serve, skipped };
}

/** Adds one picture, video, sound or model to `manifest` under `key`; why not, when it could not be read. */
export function declareMedia(manifest: Manifest, key: string, src: string, file: string, ffprobe?: string | null): string | null {
    const ext = path.extname(file).toLowerCase();
    const sizeBytes = fs.statSync(file).size;
    if (IMAGE.has(ext)) {
        const size = imageSize(file, ext);
        if (!size) return 'its size could not be read from the file';
        manifest.image[key] = { src, ...size, sizeBytes };
    } else if (VIDEO.has(ext) || AUDIO.has(ext)) {
        const probed = ffprobe ? probeMedia(ffprobe, file) : null;
        if (!probed) return ffprobe ? 'ffprobe could not read it' : 'video and audio need ffprobe (run `motionscript doctor`)';
        if (VIDEO.has(ext) && probed.width && probed.height) {
            manifest.video[key] = { src, width: probed.width, height: probed.height, duration: probed.duration, sizeBytes };
        } else {
            manifest.audio[key] = { src, duration: probed.duration, sizeBytes };
        }
    } else if (FILE.has(ext)) {
        manifest.file[key] = { src, sizeBytes };
    }
    return null;
}

export interface FontFace {
    family: string;
    weight: number;
    italic: boolean;
}

const STYLE_WORD = /\s+(?:\d+(?:\.\d+)?pt|opsz\d*|(?:extra|ultra|semi|demi)?(?:thin|hairline|light|regular|normal|book|medium|bold|black|heavy)|italic|oblique)$/i;

/**
 * The family a person writes, from the one a static instance declares: Google's files name a weight, an optical
 * size or both after it ("DM Sans 9pt", "Space Grotesk Light", "Bricolage Grotesque 96pt ExtraBold").
 */
export function baseFamily(family: string): string {
    let out = family.trim();
    for (let next = out.replace(STYLE_WORD, ''); next !== out && next !== ''; next = out.replace(STYLE_WORD, '')) out = next;
    return out;
}

/** The manifest key: `family@weight`, `i` appended for an italic, so an italic never replaces its upright face. */
export function fontKey(face: FontFace): string {
    return `${face.family}@${face.weight}${face.italic ? 'i' : ''}`;
}

/**
 * `Playfair Display-Bold`, `PlayfairDisplay-700`, `Lora-BoldItalic` or `Lora-400i` → family, weight and slant; a file
 * without a weight is 400. Only the file name: {@link readFontFace} reads the family a face really declares.
 */
export function faceOf(name: string): FontFace {
    const italicWord = /[-_ ]?(italic|oblique)$/i;
    const italic = italicWord.test(name) || /[-_ ]\d{3}i$/i.test(name);
    const upright = name.replace(italicWord, '').replace(/([-_ ]\d{3})i$/i, '$1');
    const match = /^(.*?)[-_ ]((?:extra|ultra|semi|demi)?[a-z]+|\d{3})$/i.exec(upright);
    if (match) {
        const word = match[2].toLowerCase();
        const weight = /^\d{3}$/.test(word) ? Number(word) : WEIGHTS[word];
        if (weight) return { family: match[1].trim(), weight, italic };
    }
    return { family: upright.trim() || name, weight: 400, italic };
}

/**
 * The family, weight and slant a TrueType, OpenType, WOFF or WOFF2 file declares (`name` IDs 16 then 1, `OS/2` weight
 * class and italic bit), or `null` for a file it cannot read. The engine matches a text's `fontFamily` against this
 * family, so `PlayfairDisplay-Bold.ttf` declares "Playfair Display" whatever the file is called.
 */
export function readFontFace(file: string | Buffer): Partial<FontFace> | null {
    try {
        const tables = fontTables(typeof file === 'string' ? fs.readFileSync(file) : file);
        const out: Partial<FontFace> = {};
        const name = tables.get('name');
        if (name !== undefined) {
            const records = name.readUInt16BE(2);
            const strings = name.readUInt16BE(4);
            const found = new Map<number, string>();
            for (let i = 0; i < records; i++) {
                const at = 6 + i * 12;
                const platform = name.readUInt16BE(at);
                const language = name.readUInt16BE(at + 4);
                const id = name.readUInt16BE(at + 6);
                if (id !== 1 && id !== 16) continue;
                const start = strings + name.readUInt16BE(at + 10);
                const raw = name.subarray(start, start + name.readUInt16BE(at + 8));
                if (platform === 3 && (language === 0x409 || !found.has(id))) {
                    found.set(id, Buffer.from(raw).swap16().toString('utf16le'));
                } else if (platform === 1 && !found.has(id)) {
                    found.set(id, raw.toString('latin1'));
                }
            }
            const family = (found.get(16) ?? found.get(1))?.trim();
            if (family) out.family = family;
        }
        const os2 = tables.get('OS/2');
        if (os2 !== undefined) {
            const weight = os2.readUInt16BE(4);
            if (weight >= 1 && weight <= 1000) out.weight = weight;
            out.italic = (os2.readUInt16BE(62) & 1) === 1;
        }
        return out;
    } catch {
        return null;
    }
}

// WOFF2 names these by index in its table directory; `glyf` and `loca` are the two it transforms by default.
const WOFF2_TAGS: Record<number, string> = { 5: 'name', 6: 'OS/2', 10: 'glyf', 11: 'loca' };

/** A font file's tables by tag; of a WOFF2, those in {@link WOFF2_TAGS}. */
function fontTables(b: Buffer): Map<string, Buffer> {
    const signature = b.toString('latin1', 0, 4);
    const tables = new Map<string, Buffer>();
    if (signature === 'wOF2') {
        // A collection's directory has more after it: not read.
        if (b.toString('latin1', 4, 8) === 'ttcf') return tables;
        let at = 48;
        const length = () => {
            let value = 0, byte: number;
            do {
                byte = b.readUInt8(at++);
                value = value * 128 + (byte & 0x7f);
            } while (byte & 0x80);
            return value;
        };
        const spans: Array<[string, number, number]> = [];
        let offset = 0;
        for (let i = b.readUInt16BE(12); i > 0; i--) {
            const flags = b.readUInt8(at++);
            let tag = WOFF2_TAGS[flags & 0x3f] ?? '';
            if ((flags & 0x3f) === 0x3f) {
                tag = b.toString('latin1', at, at + 4);
                at += 4;
            }
            let size = length();
            const transformed = tag === 'glyf' || tag === 'loca' ? flags >> 6 === 0 : flags >> 6 !== 0;
            if (transformed) size = length();
            spans.push([tag, offset, size]);
            offset += size;
        }
        const data = zlib.brotliDecompressSync(b.subarray(at, at + b.readUInt32BE(20)));
        for (const [tag, start, size] of spans) tables.set(tag, data.subarray(start, start + size));
        return tables;
    }
    const woff = signature === 'wOFF';
    const count = b.readUInt16BE(woff ? 12 : 4);
    for (let i = 0; i < count; i++) {
        const at = woff ? 44 + i * 20 : 12 + i * 16;
        // Read first: a directory that runs past the file is not a font.
        const offset = b.readUInt32BE(at + (woff ? 4 : 8));
        const size = b.readUInt32BE(at + (woff ? 8 : 12));
        const tag = b.toString('latin1', at, at + 4);
        if (tag !== 'name' && tag !== 'OS/2') continue;
        const raw = b.subarray(offset, offset + size);
        tables.set(tag, woff && size < b.readUInt32BE(at + 12) ? zlib.inflateSync(raw) : raw);
    }
    return tables;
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

/** The format a file's first bytes say it is, whatever its name says: an editor may store a PNG as WebP. */
function sniffImage(b: Buffer): string | null {
    if (b.length >= 4 && b.readUInt32BE(0) === 0x89504e47) return '.png';
    if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return '.jpg';
    if (b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') return '.webp';
    if (b.toString('ascii', 0, 3) === 'GIF') return '.gif';
    if (b.toString('ascii', 4, 8) === 'ftyp' && /^avi[fs]$/.test(b.toString('ascii', 8, 12))) return '.avif';
    if (b.toString('latin1', 1, 7) === 'KTX 20') return '.ktx2';
    return null;
}

/** Width and height from the file's header, without decoding it. */
export function imageSize(file: string, ext: string): { width: number; height: number } | null {
    const bytes = fs.readFileSync(file);
    const named = sizeAs(bytes, ext);
    if (named) return named;
    const sniffed = sniffImage(bytes);
    return sniffed && sniffed !== ext ? sizeAs(bytes, sniffed) : null;
}

function sizeAs(bytes: Buffer, ext: string): { width: number; height: number } | null {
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
            case '.ktx2':
                return bytes.toString('latin1', 1, 7) === 'KTX 20' ? { width: bytes.readUInt32LE(20), height: bytes.readUInt32LE(24) } : null;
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
