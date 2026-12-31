import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { main } from '../cli.js';
import { parseAddress } from '../kit-address.js';
import { diffText } from '../kit-copies.js';
import { readKitSource } from '../kit-source.js';

const brick = (tint: string, from = '../shared/clay') => `import { component2d, Graphics2D } from "@motionscript/sdk/v1";
import { clay } from "${from}";

export default component2d({ key: "brick", state: { tint: "${tint}" }, render: (ctx, state) => ctx.draw(new Graphics2D().rect({ width: 40 * clay, height: 20 }).fill(state.tint)) });
`;
const KIT: Record<string, string> = {
    'kit.json': JSON.stringify({ id: 'realism', name: 'Realism', line: 'Worn, real things.', items: ['brick', 'plaster', 'thud'] }),
    'shared/clay.ts': 'export const clay = 2;\n',
    'brick/node.tsx': brick('#a33'),
    'brick/part.json': '{ "name": "Brick", "line": "One brick." }',
    'plaster/shader.json': '{ "scope": "surface", "uniforms": { "rough": 0.5 }, "controls": [] }',
    'plaster/shader.wgsl': 'struct Params { rough: f32 }\nfn surface(in: SurfaceIn) -> Surface { return new_surface(in); }\n',
    'plaster/part.json': '{ "name": "Plaster", "line": "Old plaster." }',
    'thud/part.json': '{ "name": "Thud", "line": "A brick falls.", "file": "thud.wav", "credit": "Kevin", "licence": "CC0-1.0" }',
    'thud/thud.wav': 'RIFFthud',
};
const buffers = (files: Record<string, string>) => Object.fromEntries(Object.entries(files).map(([name, text]) => [name, Buffer.from(text)]));

/** A tar as GitHub makes one: a folder over everything, long paths in a record of their own. */
function tarball(files: Record<string, string>): Buffer {
    const out: Buffer[] = [];
    const entry = (name: string, body: Buffer, type: string) => {
        const head = Buffer.alloc(512);
        head.write(name, 0, 100);
        head.write(`${body.length.toString(8).padStart(11, '0')} `, 124);
        head.write(type, 156);
        out.push(head, body, Buffer.alloc((512 - (body.length % 512)) % 512));
    };
    entry('pax_global_header', Buffer.from('52 comment=abc\n'), 'g');
    entry('repo-abc/', Buffer.alloc(0), '5');
    for (const [name, text] of Object.entries(files)) {
        const full = `repo-abc/${name}`;
        if (full.length > 60) entry('x', Buffer.from(`99 path=${full}\n`), 'x');
        entry(full.slice(0, 60), Buffer.from(text), '0');
    }
    entry('repo-abc/link', Buffer.alloc(0), '2');
    return gzipSync(Buffer.concat([...out, Buffer.alloc(1024)]));
}

let dir: string;
let home: string;
let site: Record<string, string | Buffer>;

const commitOf = (files: object) => createHash('sha1').update(JSON.stringify(files)).digest('hex');
/** `kevin/realism` on GitHub holds `files` from now on. */
function push(files: Record<string, string>, ref = 'HEAD'): string {
    const commit = commitOf(files);
    site[`https://api.github.com/repos/kevin/realism/commits/${ref}`] = commit;
    site[`https://codeload.github.com/kevin/realism/tar.gz/${commit}`] = tarball(files);
    return commit;
}

async function run(argv: string[], ask?: (question: string) => Promise<boolean>): Promise<{ code: number; json: any; text: string; err: string }> {
    const out: string[] = [];
    const err: string[] = [];
    const code = await main([...argv, '--cwd', dir, ...(ask ? [] : ['--json'])], { out: (text) => out.push(text), err: (text) => err.push(text), ...(ask && { ask }) }, { ...process.env, MOTIONSCRIPT_HOME: home, MOTIONSCRIPT_KITS_URL: 'http://127.0.0.1:9/kits' });
    const text = out.join('');
    return { code, json: ask ? null : JSON.parse(text), text, err: err.join('\n') };
}
const at = (file: string) => fs.readFileSync(path.join(dir, file), 'utf8');

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-outside-'));
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-outside-home-'));
    site = {};
    vi.stubGlobal('fetch', async (url: string) => {
        const body = site[url];
        if (body === undefined && url.startsWith('http://127.0.0.1:9')) throw new TypeError('refused');
        return body === undefined ? new Response('', { status: 404 }) : new Response(typeof body === 'string' ? body : new Uint8Array(body));
    });
});

afterEach(() => {
    vi.unstubAllGlobals();
    for (const each of [dir, home]) fs.rmSync(each, { recursive: true, force: true });
});

describe('a kit that is not ours', () => {
    it('reads each way an address is written', () => {
        expect(parseAddress('github:kevin/realism/kits/brick#v2')).toEqual({ kind: 'github', owner: 'kevin', repo: 'realism', path: 'kits/brick', ref: 'v2' });
        expect(parseAddress('https://github.com/kevin/realism.git')).toMatchObject({ owner: 'kevin', repo: 'realism', path: '', ref: null });
        expect(parseAddress('https://github.com/kevin/realism/tree/main/kits')).toMatchObject({ path: 'kits', ref: 'main' });
        expect(parseAddress('https://a.site/r/kit.json#brick')).toEqual({ kind: 'web', url: 'https://a.site/r/kit.json', part: 'brick' });
        expect(parseAddress('geography/geoGlobe')).toBeNull();
        expect(() => parseAddress('http://a.site/kit.json')).toThrow(/safe/);
        expect(() => parseAddress('https://a.site/kit.json?who=me')).toThrow(/query/);
    });

    it('says what it is and writes nothing until a person agrees', async () => {
        const commit = push({ ...KIT, 'README.md': 'hi', 'brick/brick.test.ts': 'nothing' });
        const { code, json } = await run(['add', 'github:kevin/realism']);
        expect([code, json.error.code]).toEqual([1, 'NOT_CHECKED']);
        expect(json.error.notice).toMatchObject({ from: 'github:kevin/realism', pin: commit, parts: 3, code: 2, packages: [], reaches: [] });
        expect(json.error.notice.files).toEqual(['components/realism/brick/node.tsx', 'components/realism/brick/node.json', 'components/realism/plaster.json', 'public/kits/realism/thud.wav', 'components/realism/shared/clay.ts']);
        const no = await run(['add', 'github:kevin/realism'], async () => false);
        expect(no.err).toContain('Not checked by Motionscript: github:kevin/realism at');
        expect(fs.readdirSync(dir)).toEqual([]);

        expect((await run(['add', 'github:kevin/realism', '--yes'])).code).toBe(0);
        expect(JSON.parse(at('components/realism/plaster.json')).source).toContain('fn surface');
        expect(JSON.parse(at('components/kits.json')).kits.realism).toMatchObject({ from: 'github:kevin/realism', pin: commit });
    });

    it('takes one part, with the shared code it uses, and nothing else', async () => {
        push({ ...Object.fromEntries(Object.entries(KIT).map(([name, text]) => [`kits/a-rather-long-folder-name/${name}`, text])) }, 'v2');
        await run(['add', 'github:kevin/realism/kits/a-rather-long-folder-name/brick#v2', '--yes']);
        expect(fs.readdirSync(path.join(dir, 'components/realism')).sort()).toEqual(['brick', 'shared']);
        expect(JSON.parse(at('components/kits.json')).kits.realism.from).toBe('github:kevin/realism/kits/a-rather-long-folder-name#v2');
        const type = await run(['nodes', 'brick']);
        expect(type.json.origin).toBe('components/realism/brick');
    });

    it('comes from a website that lists its files, each as it was listed', async () => {
        const files = Object.fromEntries(Object.entries(KIT).filter(([name]) => name !== 'kit.json').map(([name, text]) => [name, createHash('sha256').update(text).digest('hex')]));
        const base = 'https://kits.example.com/realism/';
        for (const [name, text] of Object.entries(KIT)) site[base + name] = text;
        expect((await run(['add', `${base}kit.json`, '--yes'])).json.error).toMatchObject({ code: 'NOT_A_KIT', fix: expect.stringContaining('--pack') });
        site[`${base}kit.json`] = JSON.stringify({ ...JSON.parse(KIT['kit.json']), files });
        expect((await run(['add', `${base}kit.json#brick`, '--yes'])).json.added).toHaveLength(1);
        site[`${base}thud/thud.wav`] = 'RIFFother';
        expect((await run(['add', `${base}kit.json#thud`, '--yes'])).json.error.code).toBe('KITS_NOT_TRUSTED');
        site[`${base}kit.json`] = JSON.stringify({ ...JSON.parse(KIT['kit.json']), files: { '../secret': 'x' } });
        expect((await run(['add', `${base}kit.json`, '--yes'])).json.error.code).toBe('KITS_NOT_TRUSTED');
    });

    it('updates to another tag, shared code and all, a file at a time where one was edited', async () => {
        push(KIT, 'v1');
        await run(['add', 'github:kevin/realism#v1', '--yes']);
        fs.appendFileSync(path.join(dir, 'components/realism/brick/node.tsx'), '// mine\n');
        const { 'plaster/shader.json': _a, 'plaster/shader.wgsl': _b, 'plaster/part.json': _c, ...rest } = KIT;
        push({ ...rest, 'kit.json': KIT['kit.json'].replace('"plaster",', ''), 'shared/clay.ts': 'export const clay = 3;\n', 'brick/node.tsx': brick('#b44') }, 'v2');
        const questions: string[] = [];
        const { text } = await run(['update', 'github:kevin/realism#v2'], async (question) => (questions.push(question), !question.includes('edits')));
        expect(questions).toEqual([expect.stringMatching(/^Replace the \d files? nobody edited/), 'Replace components/realism/brick/node.tsx, with the edits made to it here?']);
        expect(text).toContain('Kept as edited here: components/realism/brick/node.tsx');
        expect(text).toContain('No longer offered, and left as they are: realism/plaster');
        expect(at('components/realism/shared/clay.ts')).toContain('3');
        expect(at('components/realism/brick/node.tsx')).toContain('// mine');
        expect(JSON.parse(at('components/kits.json')).kits.realism.from).toBe('github:kevin/realism#v2');
        // What was kept is offered again, until it is taken.
        expect((await run(['update'])).json.updates[0].files).toEqual([expect.objectContaining({ state: 'edited', done: false })]);
    });

    it('goes into code as components, values and file names, all from one index', async () => {
        fs.writeFileSync(path.join(dir, 'package.json'), '{ "name": "site" }');
        fs.mkdirSync(path.join(dir, 'src'));
        push({
            ...KIT,
            'brick/node.tsx': `import marks from "./assets/marks.csv";\n${brick('#a33')}export { marks };\n`,
            'brick/assets/marks.csv': 'a,b\n1,2\n',
        });
        const { json } = await run(['add', 'github:kevin/realism', '--yes']);
        expect(json.added.map((each: { path: string }) => each.path)).toEqual(['src/motionscript/realism/brick', 'src/motionscript/realism/plaster.ts', 'public/kits/realism/thud.wav']);
        const { build } = await import('esbuild');
        const { outputFiles } = await build({ entryPoints: [path.join(dir, 'src/motionscript/index.ts')], bundle: true, write: false, format: 'cjs', platform: 'node', packages: 'external' });
        const made = { exports: {} as Record<string, any> };
        new Function('module', 'exports', 'require', outputFiles[0].text)(made, made.exports, () => ({ component2d: (spec: object) => spec, Graphics2D: class {} }));
        expect(made.exports.nodes).toEqual([made.exports.Brick]);
        expect(made.exports.Brick.key).toBe('brick');
        expect(made.exports.plaster).toEqual({ source: KIT['plaster/shader.wgsl'], uniforms: { rough: 0.5 } });
        expect(made.exports.thud).toBe('kits/realism/thud.wav');
        expect(at('src/motionscript/realism/brick/assets/marks.csv.ts')).toBe('export default "kits/realism/brick/marks.csv";\n');
        expect(at('public/kits/realism/brick/marks.csv')).toContain('1,2');
    });
});

describe('a kit\'s source', () => {
    it('says everything that is wrong with it at once', () => {
        const { problems } = readKitSource(buffers({
            ...KIT,
            'kit.json': JSON.stringify({ name: 'Realism', items: ['brick', 'plaster', 'thud', 'nothing', 'shared'] }),
            'brick/node.tsx': `import _ from "lodash";\n${brick('#a33', '../shared/mud')}\n// fetch is fine in a comment, and "window" in a string\nconst a = "window"; fetch("https://x");\n`,
        }), 'here');
        expect(problems.map(({ path: file, message }) => `${file}: ${message}`)).toEqual([
            expect.stringMatching(/^kit.json: Has no "line"/),
            expect.stringMatching(/^brick\/node.tsx: Imports "lodash"/),
            expect.stringMatching(/^brick\/node.tsx: Imports "..\/shared\/mud", which is not there/),
            expect.stringMatching(/^brick\/node.tsx: Uses `fetch`/),
            expect.stringMatching(/^nothing: Is no part/),
            expect.stringMatching(/^shared: No part can have this name/),
        ]);
        expect(readKitSource(buffers(KIT), 'here').problems).toEqual([]);
        expect(() => readKitSource({}, 'here')).toThrow(/no kit.json/);
    });
});

describe('a file\'s change', () => {
    const lines = (...names: Array<string | number>) => Buffer.from(names.map((name) => `${name}\n`).join(''));
    const ten = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];

    it('is told line by line, with a few around it', () => {
        const swapped = ten.map((n) => (n === 2 ? 'two' : n === 12 ? 'twelve' : n));
        expect(diffText({ file: 'a.ts', state: 'changed', before: lines(...ten), after: lines(...swapped) })).toBe([
            '--- a.ts', '+++ a.ts', '@@ -1,5 +1,5 @@', ' 1', '-2', '+two', ' 3', ' 4', ' 5', '@@ -9,4 +9,4 @@', ' 9', ' 10', ' 11', '-12', '+twelve',
        ].join('\n'));
        expect(diffText({ file: 'a.ts', state: 'new', before: null, after: lines(1) })).toContain('@@ -0,0 +1,1 @@\n+1');
        expect(diffText({ file: 'a.wav', state: 'changed', before: lines(1), after: null })).toBe('a.wav: 2 bytes to gone');
    });
});
