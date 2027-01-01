import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { parseInvocation, parseSize } from '../args.js';
import { main } from '../cli.js';
import { COMMAND_HELP } from '../help.js';
import { parseAt, stillFileName } from '../commands/still.js';
import { starterDocument } from '../commands/init.js';
import { nearestAlignment } from '../commands/check.js';
import { component3dNodes, feedsScript, scanComponents } from '../components.js';
import { doctorSummary } from '../commands/doctor.js';
import type { TimedClip } from '../frames.js';
import { deadStretches } from '../layout-lint.js';
import { stillStretches, tileMeans } from '../motion.js';
import { baseOf, baseSets, ownPart } from '../commands/nodes.js';
import { baseFamily, faceOf, imageSize, readFontFace, scanAssets } from '../manifest.js';
import { FONTS_DIR, THEMES_DIR } from '../paths.js';
import { CliError } from '../output.js';
import { openEngine, resolveProject } from '../project.js';
import { cacheFamilies, copyFamily, fontCacheDir } from '../font-cache.js';
import { bundleNodeFiles } from '@motionscript/server';
import { compileTheme, THEME_STYLE_NAMES, type Theme } from '@motionscript/sdk/theme';
import {
    baseOf as themeBase, COLOR_TOKENS, ENERGIES, ENTRANCES, loadThemes, themeFiles, matchesTag, pickAuto, resolveTheme, sourceOf, TEXT_STYLES, themeGuide, tokensFor, withTheme,
} from '../themes.js';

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

/** A TrueType header with only a `name` table (family, name ID 1) and an `OS/2` weight: what readFontFace reads. */
function fakeFont(family: string, weight: number): Buffer {
    const text = Buffer.from(family, 'utf16le').swap16();
    const name = Buffer.alloc(18 + text.length);
    name.writeUInt16BE(0, 0);
    name.writeUInt16BE(1, 2);
    name.writeUInt16BE(18, 4);
    name.writeUInt16BE(3, 6);
    name.writeUInt16BE(1, 8);
    name.writeUInt16BE(0x409, 10);
    name.writeUInt16BE(1, 12);
    name.writeUInt16BE(text.length, 14);
    name.writeUInt16BE(0, 16);
    text.copy(name, 18);
    const os2 = Buffer.alloc(96);
    os2.writeUInt16BE(weight, 4);
    const head = Buffer.alloc(12 + 2 * 16);
    head.writeUInt32BE(0x00010000, 0);
    head.writeUInt16BE(2, 4);
    const tables: Array<[string, Buffer]> = [['name', name], ['OS/2', os2]];
    let offset = head.length;
    tables.forEach(([tag, body], i) => {
        head.write(tag, 12 + i * 16, 'latin1');
        head.writeUInt32BE(offset, 12 + i * 16 + 8);
        head.writeUInt32BE(body.length, 12 + i * 16 + 12);
        offset += body.length;
    });
    return Buffer.concat([head, name, os2]);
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
        const close = parseInvocation(['review', 'a.json', '--target', '-0.02,1.5,-.3', '--span', '2', '--at', '-1']);
        expect(close).toMatchObject({ positionals: ['a.json'], flags: { target: '-0.02,1.5,-.3', span: '2', at: '-1' } });
        expect(parseInvocation(['review', '--target=-1,0,0']).flags.target).toBe('-1,0,0');
        expect(() => parseInvocation(['review', '--target', '--real'])).toThrow(expect.objectContaining({ code: 'INVALID_OPTION' }));
        expect(() => parseInvocation(['review', '--real', '-1'])).toThrow(expect.objectContaining({ code: 'INVALID_OPTION' }));
        expect(parseInvocation(['form', '--detail', '-0.1,1,2,0.1,2,3', '--body']).flags).toMatchObject({ detail: '-0.1,1,2,0.1,2,3', body: true });
        expect(() => parseInvocation(['check', '--nope'])).toThrow(expect.objectContaining({ code: 'INVALID_OPTION', fix: expect.stringMatching(/--help/) }));
    });

    it('names the alignment a misspelt one most likely meant', () => {
        expect(nearestAlignment('bottom')).toBe('bottomCenter');
        expect(nearestAlignment('top-left')).toBe('topLeft');
        expect(nearestAlignment('right')).toBe('centerRight');
        expect(nearestAlignment('middle')).toBe('center');
        expect(nearestAlignment('somewhere')).toBeUndefined();
    });

    it('tells a colour a script or a light takes from one that paints', () => {
        const render = `Mat.shader(SEA, { uniforms: { deep: s.deep, spread: [s.tone[0]] } }); ctx.light({ type: 'lamp', color: s.glow }); ctx.draw(g.box({ fill: s.tint }))`;
        expect(['deep', 'tone', 'glow', 'tint', 'dee'].map((name) => feedsScript(render, name))).toEqual([true, true, true, false, false]);
        expect(feedsScript('Mat.shader(SEA, { uniforms: { ...s } })', 'deep')).toBe(true);
        expect(feedsScript('const uniforms = { deep: s.deep };', 'deep')).toBe(true);
    });

    it('moves the camera of a 3D starter for as long as its scene is', () => {
        const ends = (component3dNodes('mug', 4).commands as Array<{ at: number; duration: number }>).map(({ at, duration }) => at + duration);
        expect(Math.max(...ends)).toBe(4);
    });

    it('says where code that components share goes, where there is none', async () => {
        const root = tempDir(), at = path.join(root, 'components', 'hill');
        fs.mkdirSync(at, { recursive: true });
        fs.writeFileSync(path.join(at, 'node.tsx'), 'import { h } from "../shared/paper";\nexport default component3d({ key: "hill", state: { h } });\n');
        const [hill] = scanComponents(root);
        await expect(bundleNodeFiles(await import('esbuild'), hill.files, hill.shared)).rejects.toThrow('components/<name>/shared/');
    });

    it('reads --at as names, frames and times', () => {
        expect(parseAt('first,mid,last,42,59f,2.5s,1.5', 30).map((a) => a.frame)).toEqual(['first', 'mid', 'last', 42, 59, 75, 45]);
        expect(() => parseAt('f', 30)).toThrow(CliError);
        expect(() => parseAt('soon', 30)).toThrow(CliError);
        expect(stillFileName('2.5s')).toBe('2.5s.png');
    });
});

describe('dead stretches', () => {
    // 10 s at 30 fps; a beat at 0-1 s and another at 6-7 s leave 1-6 s still.
    const track = (commands: TimedClip['commands'], extra: Partial<TimedClip> = {}): TimedClip => ({
        id: 'scene', kind: 'composition', at: 'tracks[0].clip', start: 0, end: 300, nodes: [], commands: [{ at: 0, duration: 1 }, { at: 6, duration: 1 }, ...commands], ...extra,
    });

    it('warns on a track where nothing moves for more than 2.5 s', () => {
        expect(deadStretches([track([])], 30)).toEqual([{
            severity: 'warning',
            path: 'tracks[0]',
            message: 'From 1.00s to 6.00s (frames 30\u2013180) nothing moves on track scene.',
            fix: expect.stringMatching(/^Give the hold one small live move/),
        }]);
    });

    it('takes a slow drift, an unlimited loop or a playing video as movement', () => {
        expect(deadStretches([track([{ at: 1, duration: 5, type: 'moveTo' }])], 30)).toEqual([]);
        expect(deadStretches([track([{ at: 1.5, duration: 0.5, loop: { count: null } }])], 30)).toEqual([]);
        expect(deadStretches([track([{ at: 1.5, duration: 0.5, loop: { count: 1 } }])], 30)).toHaveLength(1);
        expect(deadStretches([track([], { nodes: [{ id: 'v', type: 'video', startAt: 1 }] })], 30)).toEqual([]);
    });

    it('leaves the last track\'s final 1.5 s to its end card, and counts it on an earlier track', () => {
        // Still from 7 s: 3 s to the end, 1.5 s once the end card is set aside.
        const ending = (start: number, id: string): TimedClip => ({ ...track([]), id, start, end: start + 300, commands: [{ at: 0, duration: 7 }] });
        expect(deadStretches([ending(0, 'last')], 30)).toEqual([]);
        expect(deadStretches([ending(0, 'first'), ending(300, 'last')], 30)).toEqual([expect.objectContaining({ message: expect.stringMatching(/^From 7\.00s to 10\.00s .* on track first\.$/) })]);
    });
});

describe('holds seen in the picture', () => {
    // Ten samples a second of a 2-tile picture; `at(t)` gives each tile's mean luma at time t.
    const samples = (seconds: number, at: (t: number) => [number, number]) =>
        Array.from({ length: seconds * 10 }, (_, i) => ({ time: i / 10, tiles: Float64Array.from(at(i / 10)) }));

    it('averages luma per tile', () => {
        const rgba = new Uint8Array(4 * 4 * 2).fill(0);
        for (let i = 0; i < 4 * 2; i++) if (i % 4 < 2) rgba.fill(255, i * 4, i * 4 + 3);
        expect([...tileMeans(4, 2, rgba, 2)].map((v) => Math.round(v))).toEqual([255, 0]);
    });

    it('finds a stretch where nothing changes, a pulse repeating within a second included', () => {
        const pulse = (t: number): [number, number] => [100 + 30 * Math.sin(2 * Math.PI * t), 50];
        const stretches = stillStretches(samples(8, (t) => (t < 2 ? [t * 60, 50] : pulse(t))), 8);
        expect(stretches).toHaveLength(1);
        // The ramp stops at 2 s; the pulse is matched once a frame about a second back is in it.
        expect(stretches[0][0]).toBeGreaterThanOrEqual(2);
        expect(stretches[0][0]).toBeLessThan(2.3);
        expect(stretches[0][1]).toBeCloseTo(7.95, 5);
    });

    it('breaks a stretch where a tile changes, and keeps only stretches over 2.5 s up to the end card', () => {
        const step = (t: number): [number, number] => [80, t >= 3 ? 200 : 50];
        expect(stillStretches(samples(6, step), 6)).toEqual([[0, expect.closeTo(2.95, 5)], [expect.closeTo(2.95, 5), expect.closeTo(5.95, 5)]]);
        expect(stillStretches(samples(6, step), 2.5)).toEqual([]);
    });
});

describe('the doctor summary', () => {
    it('keeps versions, problems with their fixes, and whether each editor is ready, in which workspace', () => {
        const summary = doctorSummary({
            platform: 'linux-x64', stills: true, video: false,
            checks: [
                { id: 'node', ok: true, neededFor: 'stills', detail: 'Node 22.1.0' },
                { id: 'gpu', ok: true, neededFor: 'stills', detail: 'llvmpipe (Vulkan)' },
                { id: 'ffmpeg', ok: false, neededFor: 'video', detail: `spawn ffmpeg ENOENT\n${'x'.repeat(5000)}`, fix: 'sudo apt install ffmpeg' },
            ],
        }, [
            { id: 'ed', name: 'Editor', installed: true, running: true, status: { ready: true, workspace: { id: 'w1', name: 'Channel' } } },
            { id: 'other', name: 'Other', installed: false, running: false },
        ]);
        expect(summary).toMatchObject({
            ok: false, stills: true, video: false, node: '22.1.0', gpu: 'llvmpipe (Vulkan)', ffmpeg: null,
            problems: [{ what: 'ffmpeg (needed for video): spawn ffmpeg ENOENT', fix: 'sudo apt install ffmpeg' }],
            editors: [
                { id: 'ed', name: 'Editor', installed: true, running: true, ready: true, workspace: { id: 'w1', name: 'Channel' } },
                { id: 'other', name: 'Other', installed: false, running: false, ready: false, workspace: null },
            ],
        });
    });

    it('trims an ffmpeg version to the version', () => {
        const summary = doctorSummary({ platform: 'win32-x64', stills: true, video: true, checks: [
            { id: 'ffmpeg', ok: true, neededFor: 'video', detail: 'ffmpeg version 8.0-essentials Copyright (c) 2000-2025 the FFmpeg developers; encoders: libx264, aac' },
        ] }, []);
        expect(summary.ffmpeg).toBe('8.0-essentials');
    });
});

describe('node bases', () => {
    const arg = (key: string) => ({ key, kind: 'unknown' as const });
    const shape = (extra: Record<string, unknown>, width = 0) => ({
        properties: { x: { kind: 'number', default: 0 }, width: { kind: 'number', default: width }, ...extra } as never,
        commands: { moveTo: { args: [arg('x')] } } as never,
    });

    it('shares what every member of a base has, as most describe it, and keeps what a type changes', () => {
        const rect = shape({ fill: { kind: 'fill' } });
        const label = shape({ text: { kind: 'string' } }, 100);
        const sets = baseSets([rect, label, shape({})]);
        expect(Object.keys(sets.node2d.properties)).toEqual(['x', 'width']);
        expect(sets.node2d.properties.width).toEqual({ kind: 'number', default: 0 });
        expect(Object.keys(sets.node2d.commands)).toEqual(['moveTo']);
        expect(ownPart(label, sets.node2d).properties).toEqual({ width: { kind: 'number', default: 100 }, text: { kind: 'string' } });
        expect(ownPart(rect, sets.node2d).commands).toEqual({});
        expect(baseOf({ properties: { x: {}, z: {} } as never, commands: {} })).toBe('node3d');
        expect(baseOf({ properties: { volume: {} } as never, commands: {} })).toBe('audio');
    });

    it('names a style\'s presets instead of spelling them out', () => {
        const chart = shape({ style: { kind: 'style', presets: { paper: { ink: '#000' }, neon: { ink: '#0f0' } } } });
        expect(ownPart(chart, baseSets([chart, shape({})]).node2d).properties.style).toEqual({ kind: 'style', presets: ['paper', 'neon'] });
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

    it('reads the family inside a WOFF2', () => {
        // One table, `name` or `OS/2` by its known index, in a single Brotli stream.
        const ttf = fakeFont('DM Mono', 500);
        const tables = Array.from({ length: ttf.readUInt16BE(4) }, (_, i) => {
            const at = 12 + i * 16;
            const from = ttf.readUInt32BE(at + 8);
            return { tag: ttf.toString('latin1', at, at + 4), body: ttf.subarray(from, from + ttf.readUInt32BE(at + 12)) };
        });
        const data = zlib.brotliCompressSync(Buffer.concat(tables.map((t) => t.body)));
        const header = Buffer.alloc(48);
        header.write('wOF2');
        header.writeUInt16BE(tables.length, 12);
        header.writeUInt32BE(data.length, 20);
        // Lengths under 128 are a UIntBase128 byte; the larger take two.
        const directory = tables.flatMap((t) => [t.tag === 'name' ? 5 : 6, ...(t.body.length < 128 ? [t.body.length] : [0x80 | (t.body.length >> 7), t.body.length & 0x7f])]);
        expect(readFontFace(Buffer.concat([header, Buffer.from(directory), data]))).toEqual({ family: 'DM Mono', weight: 500, italic: false });
    });

    it('declares a static instance under the family a person writes, and under its file name', () => {
        expect(baseFamily('DM Sans 9pt')).toBe('DM Sans');
        expect(baseFamily('Space Grotesk Light')).toBe('Space Grotesk');
        expect(baseFamily('Bricolage Grotesque 96pt ExtraBold')).toBe('Bricolage Grotesque');
        expect(baseFamily('Archivo SemiBold')).toBe('Archivo');
        expect(baseFamily('Inter')).toBe('Inter');
        const dir = tempDir();
        fs.mkdirSync(path.join(dir, 'fonts'));
        fs.writeFileSync(path.join(dir, 'fonts', 'DM Sans-400.ttf'), fakeFont('DM Sans 9pt', 400));
        fs.writeFileSync(path.join(dir, 'fonts', 'Space Grotesk-300.ttf'), fakeFont('Space Grotesk Light', 300));
        fs.writeFileSync(path.join(dir, 'fonts', 'Grotesk-700.ttf'), fakeFont('Bricolage Grotesque 96pt ExtraBold', 800));
        // A real face of the base family is never replaced by another file's alias.
        fs.writeFileSync(path.join(dir, 'fonts', 'Archivo-600.ttf'), fakeFont('Archivo', 600));
        fs.writeFileSync(path.join(dir, 'fonts', 'Archivo SemiBold-600.ttf'), fakeFont('Archivo SemiBold', 600));
        const { font } = scanAssets(dir, { ffprobe: null }).manifest;
        expect(font['DM Sans@400']).toMatchObject({ fontFamily: 'DM Sans', src: 'fonts/DM Sans-400.ttf' });
        expect(font['DM Sans 9pt@400']).toBeDefined();
        expect(font['Space Grotesk@300']).toMatchObject({ fontFamily: 'Space Grotesk', fontWeight: 300 });
        expect(font['Bricolage Grotesque@800']).toMatchObject({ src: 'fonts/Grotesk-700.ttf' });
        expect(font['Grotesk@800']).toMatchObject({ src: 'fonts/Grotesk-700.ttf' });
        expect(font['Archivo@600'].src).toBe('fonts/Archivo-600.ttf');
    });

    it('reads image sizes from headers', () => {
        const dir = tempDir();
        fs.writeFileSync(path.join(dir, 'a.png'), png(7, 5));
        fs.writeFileSync(path.join(dir, 'b.svg'), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 40"></svg>');
        expect(imageSize(path.join(dir, 'a.png'), '.png')).toEqual({ width: 7, height: 5 });
        expect(imageSize(path.join(dir, 'b.svg'), '.svg')).toEqual({ width: 120, height: 40 });
        fs.writeFileSync(path.join(dir, 'e.ktx2'), Buffer.concat([Buffer.from([0xab]), Buffer.from('KTX 20'), Buffer.alloc(13), Buffer.from([0, 1, 0, 0, 128, 0, 0, 0])]));
        expect(imageSize(path.join(dir, 'e.ktx2'), '.ktx2')).toEqual({ width: 256, height: 128 });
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

    /** A folder with these files; a package.json that names the engine is written `engine`. */
    const tree = (...files: string[]) => {
        const dir = tempDir();
        for (const file of files) {
            const [name, holds] = file.split('=');
            fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
            fs.writeFileSync(path.join(dir, name), holds === 'engine' ? JSON.stringify({ dependencies: { '@motionscript/server': '1.0.0' } }) : '{}');
        }
        return dir;
    };

    it('is a code project from any folder of a package that names the engine and has an entry', () => {
        const dir = tree('package.json=engine', 'src/project.ts', 'video.json', 'scenes/intro.json');
        const code = { root: dir, mode: 'code' };
        expect(resolveProject(dir)).toMatchObject({ ...code, documentPath: path.join(dir, 'video.json') });
        expect(resolveProject(dir, 'scenes/intro.json')).toMatchObject(code);
        expect(resolveProject(path.join(dir, 'scenes'))).toMatchObject({ ...code, documentPath: path.join(dir, 'video.json') });
        expect(resolveProject(path.join(dir, 'scenes'), 'intro.json')).toMatchObject(code);
    });

    it('takes no part in a package around it that only uses the engine', () => {
        const dir = tree('package.json=engine', 'film/scene.json');
        expect(resolveProject(path.join(dir, 'film'), 'scene.json')).toMatchObject({ root: path.join(dir, 'film'), mode: 'document' });
        expect(() => resolveProject(path.join(dir, 'film'))).toThrow(expect.objectContaining({ code: 'NO_DOCUMENT' }));
    });

    it('is the folder that has a video.json or a package.json of its own, and nothing above a repository', () => {
        for (const own of ['film/video.json', 'film/package.json', 'film/.git']) {
            const dir = tree('package.json=engine', 'src/project.ts', own, 'film/scene.json', 'film/more/scene.json');
            expect(resolveProject(path.join(dir, 'film'), 'scene.json')).toMatchObject({ root: path.join(dir, 'film'), mode: 'document' });
            expect(resolveProject(dir, 'film/more/scene.json')).toMatchObject({ mode: 'document' });
        }
        const repository = tree('package.json=engine', 'src/project.ts', '.git', 'scenes/intro.json');
        expect(resolveProject(repository, 'scenes/intro.json')).toMatchObject({ root: repository, mode: 'code' });
    });

    it('says which folder it took when that one lacks the engine', async () => {
        const dir = tree('package.json=engine', 'src/project.ts', 'scenes/intro.json');
        // Nothing to load in it, as pnpm's NODE_PATH would find this repository's own where there is none.
        fs.mkdirSync(path.join(dir, 'node_modules', '@motionscript', 'server'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'node_modules', '@motionscript', 'server', 'package.json'), '{ "name": "@motionscript/server", "exports": {} }');
        await expect(openEngine(resolveProject(dir, 'scenes/intro.json'))).rejects.toMatchObject({ code: 'NOT_INSTALLED', message: expect.stringContaining(`The project is ${dir}, as its package.json names`), fix: expect.stringContaining(`in ${dir}`) });
    });

    it('starts with a document whose first scene fades its title in', () => {
        const doc = starterDocument({ name: 'Hi', width: 1080, height: 1920, fps: 30, duration: 5 });
        expect(doc.viewport).toEqual({ width: 1080, height: 1920 });
        expect(doc.tracks[0].clip.commands[0]).toMatchObject({ type: 'fadeTo', targetId: 'title' });
    });
});

describe('the built-in themes', () => {
    const library = loadThemes();
    const tokens = new Map(library.map((t) => [t.id, compileTheme(t)]));
    const colorsOf = (t: Theme) => tokens.get(t.id)!.colors as Record<string, string>;
    const energy = (t: Theme) => t.tags?.energy as string;
    const words = (t: Theme, key: string) => (t.tags?.[key] ?? []) as string[];

    it('holds fifteen themes, each over the same colours, text styles and node styles, with a finish, a guide and five plates', () => {
        expect(library.length).toBe(15);
        expect(new Set(library.map((t) => t.id)).size).toBe(library.length);
        for (const theme of library) {
            expect(theme.id).toMatch(/^[a-z0-9-]+$/);
            expect(theme.format).toBe(1);
            expect(theme.extends).toBeUndefined();
            expect(theme.colors.map((c) => c.id)).toEqual(expect.arrayContaining([...COLOR_TOKENS]));
            const extra = theme.colors.filter((c) => !(COLOR_TOKENS as readonly string[]).includes(c.id));
            for (const color of extra) expect(color.usage, `${theme.id} says what ${color.id} is for`).toBeTruthy();
            expect(theme.styles!.map((s) => s.id)).toEqual(expect.arrayContaining([...THEME_STYLE_NAMES]));
            for (const style of theme.styles!) expect(style.usage, `${theme.id} says what ${style.id} is for`).toBeTruthy();
            expect(theme.finishes!.length).toBeGreaterThan(0);
            expect(theme.guide!.length).toBeGreaterThan(400);
            expect(theme.rules).toContainEqual({ kind: 'namedStyles' });
            const files = themeFiles(theme, THEMES_DIR);
            expect(files.sheet, `${theme.id} has its picture sheet`).toBeDefined();
            expect(files.plates.map((p) => p.id)).toEqual(['object', 'place', 'data', 'diagram', 'motion']);
            for (const plate of files.plates) expect(plate.document && plate.picture, `${theme.id}: ${plate.id} has its document and picture`).toBeTruthy();
            for (const color of theme.colors) {
                expect(color.value).toMatch(/^(#[0-9A-F]{6}|\{[a-z0-9-]+\})$/);
            }
            expect(theme.text.map((t) => t.id).sort()).toEqual([...TEXT_STYLES].sort());
            const fonts = new Set((theme.fonts ?? []).map((f) => f.id));
            for (const style of theme.text) {
                expect(fonts, `${theme.id} fetches ${style.font}`).toContain(style.font);
                expect(COLOR_TOKENS, `${theme.id} colours text with a token`).toContain(style.color);
            }
            for (const font of theme.fonts ?? []) {
                expect(font.source).toBe('google');
                expect(['Inter', 'JetBrains Mono']).toContain(font.fallback);
            }
            expect(theme.roles).toMatchObject({ background: 'background', text: 'body' });
            expect(Object.keys(tokens.get(theme.id)!.typography!).sort()).toEqual(['default', ...TEXT_STYLES].sort());
            expect(colorsOf(theme)['series-3'], theme.id).toMatch(/^#/);
            expect(ENTRANCES).toContain(theme.motion?.entrance?.kind);
            expect(ENERGIES).toContain(energy(theme));
            expect(theme.motion?.stagger).toBeGreaterThan(0);
            expect(words(theme, 'mood').length + words(theme, 'use').length).toBeGreaterThanOrEqual(3);
        }
    });

    it('looks different from one theme to the next', () => {
        const looks = library.map((t) => `${colorsOf(t).background} ${colorsOf(t).primary} ${tokens.get(t.id)!.typography!.title.fontFamily}`);
        expect(new Set(looks).size).toBe(library.length);
        expect(new Set(library.map((t) => t.finishes![0].source)).size).toBe(library.length);
    });

    it('picks the least recently used theme for auto, never the same twice in a row while others are left', () => {
        const recent: Array<{ id: string; at: string }> = [];
        const picked: string[] = [];
        for (let i = 0; i < library.length; i++) {
            const theme = pickAuto(library, recent, undefined, () => 0.5);
            picked.push(theme.id);
            recent.unshift({ id: theme.id, at: '' });
        }
        expect(new Set(picked).size).toBe(library.length);
        // With every theme used, the oldest comes round again.
        expect(pickAuto(library, recent, undefined, () => 0.5).id).toBe(picked[0]);
        const calm = pickAuto(library, [], 'calm');
        expect(matchesTag(calm, 'calm')).toBe(true);
        expect(() => pickAuto(library, [], 'nonsense')).toThrow(/No theme is tagged/);
    });

    it('sets a family the project cannot render in its fallback, and themes every clip that has its own', () => {
        const theme = library.find((t) => t.id === 'field-notebook')!;
        const { tokens: compiled, fallbacks } = tokensFor(theme, new Set(['Inter', 'JetBrains Mono']));
        expect(fallbacks).toEqual([{ family: 'EB Garamond', used: 'Inter' }]);
        expect(new Set(Object.values(compiled.typography!).map((p) => p.fontFamily))).toEqual(new Set(['Inter']));
        expect(compiled.styles).toHaveProperty('shape');
        expect(tokensFor(theme, new Set(['EB Garamond'])).fallbacks).toEqual([]);

        const source = sourceOf(theme);
        expect(source).toEqual({ id: 'field-notebook', revision: 1 });
        const doc = { kind: 'project', tracks: [{ clip: { theme: { colors: {} } } }, { clip: {} }] };
        const themed = withTheme(doc, compiled, source) as { theme: unknown; themeSource: unknown; tracks: Array<{ clip: { theme?: unknown } }> };
        expect(themed.theme).toBe(compiled);
        expect(themed.themeSource).toBe(source);
        expect(themed.tracks[0].clip.theme).toBe(compiled);
        expect(themed.tracks[1].clip.theme).toBeUndefined();
    });

    it('starts a themed project with tokens and text styles, not literals', () => {
        const { tokens: compiled } = tokensFor(library[0], new Set());
        const themeSource = sourceOf(library[0]);
        const doc = starterDocument({ name: 'Hi', width: 1920, height: 1080, fps: 30, duration: 5, theme: compiled, themeSource });
        expect(doc.theme).toBe(compiled);
        expect(doc.themeSource).toEqual({ id: library[0].id, revision: 1 });
        const [root, title] = doc.tracks[0].clip.nodes;
        expect(root.props).toEqual({ fill: 'background' });
        expect(title.props).toEqual({ text: 'Hi', variant: 'title', opacity: 0 });
    });

    it('reads a theme from a path, and finds the theme it extends beside it or built in', () => {
        const dir = tempDir();
        const child: Theme = { format: 1, id: 'ours', name: 'Ours', extends: 'engraving', colors: [{ id: 'accent', name: 'Accent', value: '#00AAFF' }], text: [] };
        fs.writeFileSync(path.join(dir, 'ours.theme.json'), JSON.stringify(child));
        const { theme, file } = resolveTheme(library, 'ours.theme.json', dir);
        expect(theme.id).toBe('ours');
        expect(file).toBe(path.join(dir, 'ours.theme.json'));
        const base = themeBase(theme, library, [dir])!;
        expect(base.id).toBe('engraving');
        expect(tokensFor(theme, new Set(), { base }).tokens.colors).toMatchObject({ accent: '#00AAFF', ink: '#1D4A3C' });
        expect(() => themeBase({ ...child, extends: 'nowhere' }, library, [dir])).toThrow(/neither beside it nor built in/);
        expect(() => resolveTheme(library, 'nope', dir)).toThrow(/No theme "nope"/);
    });

    it('writes THEME.md with the guide, every colour and text style and their usage, fonts, motion and avoid', () => {
        const theme: Theme = {
            ...library.find((t) => t.id === 'chalkboard')!,
            guide: '## Intent\nChalk, one line at a time.',
            rules: [{ kind: 'maxPerFrame', color: 'accent', max: 1 }, { kind: 'textLength', style: 'title', maxWords: 5 }],
        };
        const md = themeGuide(theme, compileTheme(theme), sourceOf(theme));
        expect(md).toMatch(/^# Chalkboard\n/);
        expect(md).toContain('Theme `chalkboard`, revision 1.');
        expect(md).toContain('## Intent\nChalk, one line at a time.');
        expect(md).toMatch(/\| `background` \| #264238 \| .+ \|/);
        expect(md).toMatch(/\| `solid` \| .+ \| .*sphere3d.* \|/);
        expect(md).toContain('## Finishes');
        expect(md).toMatch(/\| `title` \| Caveat Brush \| \d+ \| \d+ \| `ink` \|/);
        expect(md).toContain('`series-1` to `series-');
        expect(md).toContain('## Motion');
        expect(md).toContain('## Avoid');
        expect(md).toContain('- At most 1 visible node paints with `accent` in any frame.');
        expect(md).toContain('- A `title` text has at most 5 words.');
    });
});

describe('the font cache', () => {
    it('serves a cached family offline, reports a missing one, and copies a family into a project', async () => {
        const env = { MOTIONSCRIPT_HOME: tempDir() };
        expect(await cacheFamilies(env, ['Lora'], { offline: true })).toEqual({ cached: [], fetched: [], failed: [{ family: 'Lora', reason: expect.stringMatching(/not cached/) }] });
        const dir = fontCacheDir(env, 'Lora');
        expect(path.relative(env.MOTIONSCRIPT_HOME, dir)).toBe(path.join('fonts', 'lora'));
        fs.mkdirSync(dir, { recursive: true });
        fs.copyFileSync(path.join(FONTS_DIR, 'inter', 'inter-400.ttf'), path.join(dir, 'Lora-400.ttf'));
        const { cached, fetched } = await cacheFamilies(env, ['Lora', 'Lora'], { offline: true });
        expect(cached).toEqual([{ family: 'Lora', dir }]);
        expect(fetched).toEqual([]);

        const publicDir = path.join(tempDir(), 'public');
        expect(copyFamily(cached[0], publicDir)).toEqual(['fonts/Lora-400.ttf']);
        expect(Object.values(scanAssets(publicDir).manifest.font).map((f) => f.fontFamily)).toContain('Lora');
        // Served from the cache instead, under the family asked for, behind the project's own faces.
        const served = scanAssets(tempDir(), { fontCache: cached });
        const face = served.manifest.font['Lora@400'];
        expect(served.serve[face.src]).toBe(path.join(dir, 'Lora-400.ttf'));
        expect(served.manifest.font['Inter@400'].src).toBe('/_motionscript/fonts/inter-400.ttf');
    });
});

describe('--help', () => {
    const said = async (...args: string[]) => {
        let out = '';
        const code = await main(args, { out: (t) => (out += t), err: () => {} });
        return { code, out };
    };

    it('shows one command with examples that parse, and all of them without one', async () => {
        for (const [name, { takes, examples }] of Object.entries(COMMAND_HELP)) {
            const { code, out } = await said(name, '--help');
            expect(code).toBe(0);
            expect(out.startsWith(`Usage: motionscript ${name}${takes && ` ${takes}`} [options]`)).toBe(true);
            expect(out).toContain(examples[0]);
            expect(out).not.toContain(name === 'pull' ? 'Contact sheets' : 'Write the project open in the editor back');
            for (const line of examples) {
                const words = [...line.matchAll(/"([^"]*)"|\S+/g)].map((m) => m[1] ?? m[0]).slice(1);
                expect(parseInvocation(words).command).toBe(name);
            }
        }
        expect(await said('help', 'still')).toEqual(await said('still', '--help'));
        const all = (await said('--help')).out;
        for (const name of Object.keys(COMMAND_HELP)) expect(all).toMatch(new RegExp(`^  ${name}\\b`, 'm'));
    });
});
