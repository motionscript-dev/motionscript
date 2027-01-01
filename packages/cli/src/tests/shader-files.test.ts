import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { bundleNodeFiles } from '@motionscript/server';
import { probeEnvironment } from '@motionscript/server/doctor';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { main } from '../cli.js';
import { namedIssue, namingShaderFiles, readShaderFile, withShaderFiles } from '../shader-files.js';
import { pixelOf } from './png.js';

const SOFTWARE = process.platform !== 'darwin' ? ['--software'] : [];
const RED = 'fn fill(in: FillIn) -> vec4f {\n    return vec4f(1.0, 0.0, 0.0, 1.0);\n}\n';
const BROKEN = RED.replace('1.0, 0.0, 0.0', 'redd');

let root: string, dir: string, canRender = false;

beforeAll(async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ms-shader-files-')));
    dir = path.join(root, 'project');
    write({ 'look/red.wgsl': RED, 'look/notes.md': 'secret' });
    fs.writeFileSync(path.join(root, 'outside.wgsl'), 'outside');
    canRender = (await probeEnvironment({ softwareRender: process.platform !== 'darwin' })).checks.find((check) => check.id === 'gpu')?.ok ?? false;
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

function write(files: Record<string, string>): void {
    for (const [rel, text] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
        fs.writeFileSync(path.join(dir, rel), text);
    }
}

async function run(args: string[]): Promise<{ code: number; json: Record<string, unknown> }> {
    let out = '';
    const code = await main([...args, '--cwd', dir, '--json'], { out: (t) => (out += t), err: () => {} }, { ...process.env, MOTIONSCRIPT_HOME: path.join(root, 'home') });
    return { code, json: JSON.parse(out) as Record<string, unknown> };
}

const document = (...nodes: object[]) => JSON.stringify({
    kind: 'project', name: 'Files', fps: 30, viewport: { width: 200, height: 100 },
    tracks: [{ id: 'a', startAt: 0, duration: 1, clip: { kind: 'composition', commands: [], nodes: nodes.map((node, layerOrder) => ({ parentId: null, layerOrder, ...node, id: `n${layerOrder}` })) } }],
});
const rect = (fill: object) => ({ type: 'rect', props: { width: 200, height: 100, fill } });

describe('a path to a shader file', () => {
    const refused = (file: string) => expect(readShaderFile(dir, file)).toMatchObject({ message: `"${file}" is outside the project's folder.` });

    it('is read from the project\'s folder, without what an editor put round its text', () => {
        write({ 'look/windows.wgsl': '\uFEFF' + RED.replace(/\n/g, '\r\n') });
        expect(readShaderFile(dir, 'look/red.wgsl')).toEqual({ text: RED });
        expect(readShaderFile(dir, './look/../look/windows.wgsl')).toEqual({ text: RED });
    });
    it('may not climb out with ..', () => {
        refused('../outside.wgsl');
        refused('look/../../outside.wgsl');
        refused('../project-two/a.wgsl');
    });
    it('may not be absolute', () => {
        refused('/outside.wgsl');
        refused('//server/share/a.wgsl');
        refused(path.join(root, 'outside.wgsl').replace(/\\/g, '/').replace(/^[A-Za-z]:/, ''));
    });
    it('may not name a drive, a stream or an address', () => {
        refused('C:/outside.wgsl');
        refused('C:outside.wgsl');
        refused('look/notes.md:a.wgsl');
        refused('file:///outside.wgsl');
    });
    it('may not be written with backslashes', () => {
        refused('..\\outside.wgsl');
        refused('look\\red.wgsl');
    });
    it('may not go through a linked folder that leads outside', () => {
        fs.mkdirSync(path.join(root, 'elsewhere'));
        fs.writeFileSync(path.join(root, 'elsewhere', 'a.wgsl'), 'outside');
        fs.symlinkSync(path.join(root, 'elsewhere'), path.join(dir, 'linked'), 'junction');
        refused('linked/a.wgsl');
    });
    it('may not be a link to a file outside', (context) => {
        try {
            fs.symlinkSync(path.join(root, 'outside.wgsl'), path.join(dir, 'link.wgsl'), 'file');
        } catch {
            // Windows lets only some accounts link a file.
            context.skip();
        }
        refused('link.wgsl');
    });
    it('names a .wgsl file that is there', () => {
        fs.mkdirSync(path.join(dir, 'folder.wgsl'), { recursive: true });
        expect(readShaderFile(dir, 'look/notes.md')).toMatchObject({ message: '"look/notes.md" is not a .wgsl file.' });
        expect(readShaderFile(dir, 'look/gone.wgsl')).toMatchObject({ message: '"look/gone.wgsl" is not there.' });
        expect(readShaderFile(dir, 'folder.wgsl')).toMatchObject({ message: '"folder.wgsl" is not a file.' });
    });
});

describe('a document that names shader files', () => {
    it('has their text in place of their names, wherever a script goes, and nothing else changed', () => {
        const before = { a: [{ type: 'shader', file: 'look/red.wgsl', uniforms: { x: 1 } }], b: { finish: { file: 'look/red.wgsl', ink: '#000' } }, c: { type: 'model', file: 'chair.glb' } };
        const { document: after, files, issues } = withShaderFiles(before, dir);
        expect(after).toEqual({ a: [{ type: 'shader', source: RED, uniforms: { x: 1 } }], b: { finish: { source: RED, ink: '#000' } }, c: { type: 'model', file: 'chair.glb' } });
        expect((after as typeof before).c).toBe(before.c);
        expect(files).toEqual([{ file: 'look/red.wgsl', text: RED }]);
        expect(issues).toEqual([]);
        expect(namingShaderFiles(after, files)).toEqual(before);
    });

    it('is told of a file that is not there, one outside, and one given beside its text', async () => {
        write({ 'wrong.json': document(rect({ type: 'shader', file: 'look/gone.wgsl' }), rect({ type: 'shader', file: '../outside.wgsl' }), rect({ type: 'shader', file: 'look/red.wgsl', source: RED }), rect({ type: 'shader', file: 'look/notes.md' })) });
        const { code, json } = await run(['check', 'wrong.json', '--no-layout']);
        expect(code).toBe(1);
        const issues = (json.issues as Array<{ path: string; message: string }>).filter(({ path: at }) => at.includes('.fill'));
        expect(issues.map(({ path: at, message }) => [at, message])).toEqual([
            ['tracks[0].clip.nodes[0].props.fill.file', '"look/gone.wgsl" is not there.'],
            ['tracks[0].clip.nodes[1].props.fill.file', '"../outside.wgsl" is outside the project\'s folder.'],
            ['tracks[0].clip.nodes[2].props.fill.file', 'A shader is given both a `file` ("look/red.wgsl") and a `source`.'],
            ['tracks[0].clip.nodes[3].props.fill.file', '"look/notes.md" is not a .wgsl file.'],
        ]);
        expect(await run(['still', 'wrong.json', '--at', 'first', '--force'])).toMatchObject({ code: 1, json: { error: { code: 'INVALID_DOCUMENT', message: expect.stringContaining('"look/gone.wgsl" is not there.') } } });
    });

    it('draws with them, and its errors name the file and the line, a component\'s too', async (context) => {
        if (!canRender) context.skip();
        write({
            'video.json': document(rect({ type: 'shader', file: 'look/red.wgsl' }), { type: 'badge', props: { width: 50, height: 50 } }),
            'components/badge/node.tsx': 'import { component2d, Fills, Graphics2D } from "@motionscript/sdk/v1";\nexport default component2d({ key: "badge", render: (ctx) => { ctx.draw(new Graphics2D().rect({ width: 50, height: 50 }).fill(Fills.shader({ file: "look/blue.wgsl" }))); } });\n',
            'components/badge/look/blue.wgsl': RED.replace('1.0, 0.0, 0.0', '0.0, 0.0, 1.0'),
        });
        const shot = async () => pixelsOf((await run(['still', 'video.json', '--at', 'first', '--scale', '1', ...SOFTWARE])).json);
        const pixelsOf = (json: Record<string, unknown>) => {
            const [{ file }] = json.stills as Array<{ file: string }>;
            return [pixelOf(file, 10, 10), pixelOf(file, 100, 50)].map(([r, g, b]) => [r, g, b]);
        };
        expect(await shot()).toEqual([[255, 0, 0], [0, 0, 255]]);

        // A file that changed is read anew, in a component that was compiled before as well.
        write({ 'components/badge/look/blue.wgsl': RED.replace('1.0, 0.0, 0.0', '0.0, 1.0, 0.0') });
        expect((await shot())[1]).toEqual([0, 255, 0]);

        write({ 'look/red.wgsl': BROKEN, 'components/badge/look/blue.wgsl': `// one line more\n${BROKEN}` });
        const issues = (await run(['check', 'video.json', ...SOFTWARE])).json.issues as Array<{ path: string; message: string }>;
        expect(issues).toContainEqual(expect.objectContaining({ path: expect.stringMatching(/^look\/red\.wgsl:2:\d+$/), message: expect.stringContaining('redd') }));
        expect(issues).toContainEqual(expect.objectContaining({ path: expect.stringMatching(/^components\/badge\/look\/blue\.wgsl:3:\d+$/), message: expect.stringContaining('redd') }));
        write({ 'look/red.wgsl': RED });
    });

    it('goes to an editor whole, and names them again when it comes back', async () => {
        write({ 'opened.json': document(rect({ type: 'shader', file: 'look/red.wgsl' }), rect({ type: 'shader', source: RED.trim() })) });
        fs.rmSync(path.join(dir, 'components'), { recursive: true, force: true });
        let features: string[] = [];
        let sent: { document?: unknown } = {};
        const server = http.createServer((req, res) => {
            let raw = '';
            req.on('data', (c: Buffer) => (raw += c));
            req.on('end', () => {
                const json = (value: unknown) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(value));
                if (req.url === '/status') return json({ ready: true, features });
                if (req.url === '/open') {
                    sent = JSON.parse(raw) as typeof sent;
                    return json({ projectId: 'p1' });
                }
                fs.writeFileSync((JSON.parse(raw) as { path: string }).path, JSON.stringify(sent.document));
                json({ projectId: 'p1', files: [], missingFonts: [], components: [] });
            });
        });
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
        const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        fs.mkdirSync(path.join(root, 'home', 'editors'), { recursive: true });
        fs.writeFileSync(path.join(root, 'home', 'editors', 'test.json'), JSON.stringify({ protocol: 1, id: 'test.editor', name: 'Test Editor', version: '1.0.0', running: { pid: process.pid, token: 't', status: `${base}/status`, open: `${base}/open` } }));
        try {
            expect(await run(['open', 'opened.json'])).toMatchObject({ code: 1, json: { error: { code: 'NOT_SUPPORTED', message: 'Test Editor 1.0.0 can\'t open a document that names shader files.' } } });
            features = ['document'];
            expect(await run(['open', 'opened.json'])).toMatchObject({ code: 0 });
            expect(JSON.stringify(sent.document)).not.toContain('.wgsl');
            expect(await run(['pull', 'opened.json'])).toMatchObject({ code: 0 });
            const nodes = (JSON.parse(fs.readFileSync(path.join(dir, 'opened.json'), 'utf8')) as { tracks: Array<{ clip: { nodes: Array<{ props: { fill: unknown } }> } }> }).tracks[0].clip.nodes;
            expect(nodes.map((node) => node.props.fill)).toEqual([{ type: 'shader', file: 'look/red.wgsl' }, { type: 'shader', source: RED.trim() }]);
        } finally {
            await new Promise<void>((resolve) => server.close(() => resolve()));
        }
    });
});

describe('the line of an error', () => {
    const at = (source: string, line: number) => ({ kind: 'shader' as const, message: `It does not compile (line ${line}:3): no`, at: { source, line, column: 3 } });
    it('is the file\'s, where the engine put the file among code of its own', () => {
        expect(namedIssue(at(`// ours\n// ours\n${RED}// ours\n`, 4), [{ file: 'red.wgsl', text: RED }])).toEqual({ kind: 'shader', file: 'red.wgsl:2:3', message: 'It does not compile (red.wgsl:2:3): no' });
    });
    it('is left as it is for a shader that is in no file, or is wrong outside of it', () => {
        expect(namedIssue(at('fn other() {}', 1), [{ file: 'red.wgsl', text: RED }])).not.toHaveProperty('file');
        expect(namedIssue(at(`// ours\n${RED}`, 1), [{ file: 'red.wgsl', text: RED }])).not.toHaveProperty('file');
    });
});

describe('a component that names shader files', () => {
    const bundle = async (node: string, files: Record<string, string> = {}, shared?: Record<string, string>) =>
        bundleNodeFiles(await import('esbuild'), { 'node.tsx': `import { component2d, Fills } from "@motionscript/sdk/v1";\nexport default component2d({ key: "x" });\n${node}`, ...files }, shared && { kit: 'k', files: shared });
    const errors = async (...args: Parameters<typeof bundle>) => {
        const failed = await bundle(...args).then(() => null, (error: unknown) => error as { errors: Array<{ text: string; location: { file: string; line: number; column: number } }> });
        return failed!.errors.map(({ text, location: { file, line, column } }) => `${file}:${line}:${column + 1} ${text}`);
    };
    const named = (file: string) => `export const a = Fills.shader({ file: "${file}" });`;

    it('carries their text, by the path from the file that names each', async () => {
        const script = await bundle(`export { b } from "./parts/b";\n${named('a.wgsl')}`, {
            'a.wgsl': 'AAA\r\n"quoted" ${x}', 'parts/b.ts': 'import { Fills } from "@motionscript/sdk/v1";\nexport const b = [Fills.shader({ file: \'b.wgsl\' }), Fills.shader({ "file": `../a.wgsl`, }), Fills.shader({ file: "../../shared/s.wgsl" })];', 'parts/b.wgsl': 'BBB',
        }, { 's.wgsl': 'SSS' });
        const made = new Function('module', 'require', `${script}; return module.exports;`)({ exports: {} }, () => ({ component2d: () => ({}), Fills: { shader: (code: unknown) => code } })) as Record<string, unknown>;
        expect(made).toBeDefined();
        for (const text of ['BBB', 'SSS', 'AAA\\n']) expect(script).toContain(text);
        expect(script).not.toContain('.wgsl"');
    });

    it('leaves alone what only looks like a name', async () => {
        const script = await bundle('export const text = globalThis.x = ["{ file: \\"gone.wgsl\\" }", /[{"]file: "gone.wgsl"/]; // { file: "gone.wgsl" }\nexport const other = globalThis.y = { profile: "gone.wgsl", file: "notes.txt" };');
        expect(script).toContain('profile: "gone.wgsl"');
    });

    it('is told by file and line of one that is not there, outside, or beside a source', async () => {
        const outside = (file: string) => `node:node.tsx:3:33 "${file}" is outside this component: name a file in its own folder, or in \`../shared/\`, with "/" between folders.`;
        expect(await errors(named('gone.wgsl'))).toEqual(['node:node.tsx:3:33 "gone.wgsl" is not there: a shader\'s file is named from the file that names it.']);
        for (const file of ['../a.wgsl', 'parts/../../a.wgsl', '/a.wgsl', '//server/a.wgsl', 'C:/a.wgsl']) expect(await errors(named(file), { 'a.wgsl': 'A' })).toEqual([outside(file)]);
        expect(await errors('export const a = { source: "x", file: "a.wgsl" };', { 'a.wgsl': 'A' })).toEqual(['node:node.tsx:3:33 "a.wgsl" is given together with `source`. Keep one.']);
    });
});
