import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { parseInvocation, parseSize } from '../args.js';
import { parseAt, stillFileName } from '../commands/still.js';
import { starterDocument } from '../commands/init.js';
import { faceOf, imageSize, readFontFace, scanAssets } from '../manifest.js';
import { FONTS_DIR } from '../paths.js';
import { CliError } from '../output.js';
import { resolveProject } from '../project.js';

const scratch: string[] = [];
function tempDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-cli-'));
    scratch.push(dir);
    return dir;
}
afterEach(() => {
    for (const dir of scratch.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function png(width: number, height: number): Buffer {
    const chunk = (type: string, data: Buffer) => {
        const length = Buffer.alloc(4);
        length.writeUInt32BE(data.length);
        return Buffer.concat([length, Buffer.from(type, 'ascii'), data, Buffer.alloc(4)]);
    };
    const header = Buffer.alloc(13);
    header.writeUInt32BE(width, 0);
    header.writeUInt32BE(height, 4);
    header[8] = 8;
    header[9] = 6;
    const rows = Buffer.alloc((width * 4 + 1) * height);
    return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

describe('arguments', () => {
    it('reads named and WIDTHxHEIGHT sizes, and refuses anything else', () => {
        expect(parseSize(undefined)).toEqual({ width: 1920, height: 1080 });
        expect(parseSize('short')).toEqual({ width: 1080, height: 1920 });
        expect(parseSize('1280x720')).toEqual({ width: 1280, height: 720 });
        expect(() => parseSize('big')).toThrow(CliError);
    });

    it('takes --cwd over the process directory, and refuses an unknown flag with a fix', () => {
        expect(parseInvocation(['check', 'a.json', '--cwd', '/tmp/x']).cwd).toBe('/tmp/x');
        expect(() => parseInvocation(['check', '--nope'])).toThrow(expect.objectContaining({ code: 'INVALID_OPTION', fix: expect.stringMatching(/--help/) }));
    });

    it('reads --at as names, frames and times', () => {
        expect(parseAt('first,mid,last,42,2.5s,1.5', 30).map((a) => a.frame)).toEqual(['first', 'mid', 'last', 42, 75, 45]);
        expect(() => parseAt('soon', 30)).toThrow(CliError);
        expect(stillFileName('2.5s')).toBe('2.5s.png');
    });
});

describe('the asset manifest', () => {
    it('names a font file by family and weight', () => {
        expect(faceOf('Lora-Bold')).toEqual({ family: 'Lora', weight: 700, italic: false });
        expect(faceOf('Playfair Display-SemiBold')).toEqual({ family: 'Playfair Display', weight: 600, italic: false });
        expect(faceOf('Inter-500')).toEqual({ family: 'Inter', weight: 500, italic: false });
        expect(faceOf('Lora-BoldItalic')).toEqual({ family: 'Lora', weight: 700, italic: true });
        expect(faceOf('Lora-Italic')).toEqual({ family: 'Lora', weight: 400, italic: true });
        expect(faceOf('Playfair Display-700i')).toEqual({ family: 'Playfair Display', weight: 700, italic: true });
        expect(faceOf('Bungee')).toEqual({ family: 'Bungee', weight: 400, italic: false });
    });

    it('reads the family a font file declares, whatever the file is called', () => {
        expect(readFontFace(path.join(FONTS_DIR, 'inter', 'inter-700.ttf'))).toMatchObject({ family: 'Inter', weight: 700, italic: false });
        expect(readFontFace(Buffer.from('not a font'))).toBeNull();
    });

    it('reads image sizes from headers', () => {
        const dir = tempDir();
        fs.writeFileSync(path.join(dir, 'a.png'), png(7, 5));
        fs.writeFileSync(path.join(dir, 'b.svg'), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 40"></svg>');
        expect(imageSize(path.join(dir, 'a.png'), '.png')).toEqual({ width: 7, height: 5 });
        expect(imageSize(path.join(dir, 'b.svg'), '.svg')).toEqual({ width: 120, height: 40 });
        // A PNG name over WebP bytes, as an editor's library may store it.
        fs.writeFileSync(path.join(dir, 'c.png'), png(7, 5));
        expect(imageSize(path.join(dir, 'c.png'), '.webp')).toEqual({ width: 7, height: 5 });
        fs.writeFileSync(path.join(dir, 'd.txt'), 'not an image');
        expect(imageSize(path.join(dir, 'd.txt'), '.png')).toBeNull();
    });

    it('declares every file in public/ and the bundled faces', () => {
        const dir = tempDir();
        fs.mkdirSync(path.join(dir, 'fonts'));
        fs.writeFileSync(path.join(dir, 'photo.png'), png(4, 3));
        fs.writeFileSync(path.join(dir, 'fonts', 'Lora-Bold.ttf'), 'not really a font');
        fs.writeFileSync(path.join(dir, 'fonts', 'Lora-BoldItalic.ttf'), 'not really a font either');
        fs.writeFileSync(path.join(dir, 'clip.mp4'), 'not really a video');
        const { manifest, serve, skipped } = scanAssets(dir, { ffprobe: null });
        expect(manifest.image['photo.png']).toMatchObject({ width: 4, height: 3 });
        expect(manifest.font['Lora@700']).toMatchObject({ fontFamily: 'Lora', src: 'fonts/Lora-Bold.ttf' });
        expect(manifest.font['Lora@700i']).toMatchObject({ fontFamily: 'Lora', src: 'fonts/Lora-BoldItalic.ttf' });
        expect(manifest.font['Inter@400'].src).toMatch(/^\/_motionscript\/fonts\//);
        expect(fs.existsSync(serve[manifest.font['Inter@400'].src])).toBe(true);
        expect(skipped).toEqual([{ file: 'clip.mp4', reason: expect.stringMatching(/ffprobe/) }]);
    });
});

describe('projects', () => {
    it('finds video.json, and says how to start one when there is none', () => {
        const dir = tempDir();
        expect(() => resolveProject(dir)).toThrow(expect.objectContaining({ code: 'NO_DOCUMENT', fix: expect.stringMatching(/motionscript init/) }));
        fs.writeFileSync(path.join(dir, 'video.json'), '{}');
        expect(resolveProject(dir)).toMatchObject({ root: dir, mode: 'document', documentPath: path.join(dir, 'video.json') });
    });

    it('is a code project where a package.json above depends on the server', () => {
        const dir = tempDir();
        fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ dependencies: { '@motionscript/server': '1.0.0' } }));
        fs.mkdirSync(path.join(dir, 'scenes'));
        fs.writeFileSync(path.join(dir, 'scenes', 'intro.json'), '{}');
        expect(resolveProject(dir, 'scenes/intro.json')).toMatchObject({ root: dir, mode: 'code' });
    });

    it('starts with a document whose first scene fades its title in', () => {
        const doc = starterDocument({ name: 'Hi', width: 1080, height: 1920, fps: 30, duration: 5 });
        expect(doc.viewport).toEqual({ width: 1080, height: 1920 });
        expect(doc.tracks[0].clip.commands[0]).toMatchObject({ type: 'fadeTo', targetId: 'title' });
    });
});
