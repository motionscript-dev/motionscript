import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DOCUMENT_FORMAT_VERSION } from '@motionscript/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { probeEnvironment } from '@motionscript/server/doctor';
import { main } from '../cli.js';
import type { Io } from '../output.js';
import { FONTS_DIR } from '../paths.js';
import { pixelOf } from './png.js';
import { encodePng } from '@motionscript/server';

/** The commands end to end, as an agent runs them: `--json` out, exit codes, files on disk. Renders need a GPU adapter. */

async function run(args: string[]): Promise<{ code: number; json: Record<string, unknown>; err: string }> {
    let out = '';
    let err = '';
    const io: Io = { out: (t) => (out += t), err: (t) => (err += `${t}\n`) };
    const code = await main([...args, '--json'], io, { ...process.env, MOTIONSCRIPT_HOME: home });
    return { code, json: JSON.parse(out) as Record<string, unknown>, err };
}

let root: string;
let home: string;
let canRender = false;
const SOFTWARE = process.platform !== 'darwin' ? ['--software'] : [];

/** Adds nodes (and commands) to a project's first scene, written back as `name`. */
function withNodes(dir: string, name: string, nodes: object[], commands: object[] = []): string {
    const doc = JSON.parse(fs.readFileSync(path.join(dir, 'video.json'), 'utf8'));
    doc.tracks[0].clip.nodes.push(...nodes);
    doc.tracks[0].clip.commands.push(...commands);
    fs.writeFileSync(path.join(dir, name), JSON.stringify(doc));
    return name;
}

function writeFiles(dir: string, files: Record<string, string>): void {
    for (const [rel, text] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
        fs.writeFileSync(path.join(dir, rel), text);
    }
}

type LinkEntry = { editor: string; workspace?: string; projectId: string; updatedAt: string };
const readLinksFile = (dir: string) => JSON.parse(fs.readFileSync(path.join(dir, '.motionscript', 'editor.json'), 'utf8')) as { documents: Record<string, LinkEntry>; links: Record<string, LinkEntry[]> };

/**
 * Stand-in editors registered in `home`, `dev` and `rel` (two builds of one editor), served under `/<id>/`: `open`
 * answers what `answer` returns, `status` the workspace `workspaces` holds for it at the time.
 */
async function serveEditors(
    calls: Array<{ url: string; body: Record<string, unknown> }>,
    answer: (id: string, body: Record<string, unknown>) => [number, unknown],
    workspaces: Record<string, unknown> = {},
) {
    const server = http.createServer((req, res) => {
        let raw = '';
        req.on('data', (c: Buffer) => (raw += c));
        req.on('end', () => {
            const body = raw ? JSON.parse(raw) as Record<string, unknown> : {};
            const [, id, route] = /^\/(\w+)\/(\w+)$/.exec(req.url ?? '') ?? [];
            const json = (status: number, value: unknown) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));
            if (route === 'status') return json(200, { ready: true, workspace: workspaces[id] ?? null, features: [] });
            calls.push({ url: req.url ?? '', body });
            if (route === 'open') return json(...answer(id, body));
            json(404, { error: 'Unknown surface.' });
        });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    fs.mkdirSync(path.join(home, 'editors'), { recursive: true });
    for (const id of ['dev', 'rel']) {
        const running = { pid: process.pid, token: 't', status: `${base}/${id}/status`, open: `${base}/${id}/open` };
        fs.writeFileSync(path.join(home, 'editors', `${id}.json`), JSON.stringify({ protocol: 1, id, name: `Test Editor (${id})`, running }));
    }
    return {
        close: async () => {
            for (const id of ['dev', 'rel']) fs.rmSync(path.join(home, 'editors', `${id}.json`));
            await new Promise<void>((resolve) => server.close(() => resolve()));
        },
    };
}

type Issue = { severity: string; path: string; message: string; fix?: string };
const issuesOf = (result: { json: Record<string, unknown> }) => (result.json as { issues: Issue[] }).issues;

beforeAll(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-cli-cmd-'));
    home = path.join(root, 'home');
    const env = await probeEnvironment({ softwareRender: process.platform !== 'darwin' });
    canRender = env.stills;
    if (!canRender) console.warn('[skipped renders] no GPU adapter here:', env.checks.find((c) => c.id === 'gpu')?.detail);
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

describe('motionscript', () => {
    it('starts a project and finds nothing wrong with it', async () => {
        const made = await run(['init', path.join(root, 'demo'), '--name', 'Demo', '--size', 'short']);
        expect(made.code).toBe(0);
        // An older one is told that its 3D lights have a new scale.
        expect(JSON.parse(fs.readFileSync(path.join(root, 'demo', 'video.json'), 'utf8')).formatVersion).toBe(DOCUMENT_FORMAT_VERSION);
        expect(made.json).toMatchObject({ mode: 'document', size: { width: 1080, height: 1920 } });
        const checked = await run(['check', '--cwd', path.join(root, 'demo')]);
        expect(checked).toMatchObject({ code: 0, json: { ok: true, errors: 0 } });
    });

    it('starts and checks a video in a new folder of an app that uses the engine and has not installed it', async () => {
        const app = path.join(root, 'app');
        fs.mkdirSync(path.join(app, 'films'), { recursive: true });
        fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ dependencies: { '@motionscript/server': '1.0.0' } }));
        const dir = path.join(app, 'films', 'intro');
        expect(await run(['init', dir])).toMatchObject({ code: 0, json: { mode: 'document' } });
        expect(await run(['check', '--cwd', dir])).toMatchObject({ code: 0, json: { ok: true } });
        expect(await run(['check', path.join(dir, 'video.json'), '--cwd', app])).toMatchObject({ code: 0, json: { ok: true } });
        expect((await run(['nodes', 'rect', '--cwd', app])).code).toBe(0);
    });

    it('refuses to overwrite a project, and says how', async () => {
        const again = await run(['init', path.join(root, 'demo')]);
        expect(again.code).toBe(1);
        expect(again.json).toMatchObject({ error: { code: 'ALREADY_EXISTS', fix: expect.stringMatching(/--force/) } });
    });

    it('fails check on a type nobody registered, with the command that lists them', async () => {
        const file = path.join(root, 'demo', 'video.json');
        const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
        doc.tracks[0].clip.nodes.push({ id: 'x', type: 'sparkle', parentId: null, layerOrder: 9, props: {} });
        fs.writeFileSync(path.join(root, 'demo', 'broken.json'), JSON.stringify(doc));
        const checked = await run(['check', 'broken.json', '--cwd', path.join(root, 'demo')]);
        expect(checked.code).toBe(1);
        const issues = (checked.json as { issues: Array<{ message: string; fix?: string }> }).issues;
        expect(issues.find((i) => /sparkle/.test(i.message))?.fix).toMatch(/motionscript nodes/);
    });

    it('warns of every value a document from an older version states that no longer draws, and where', async () => {
        const dir = path.join(root, 'demo');
        const view = { id: 'view', type: 'canvas3d', parentId: '', layerOrder: 9, props: { width: 400, height: 300 } };
        const ball = { id: 'ball', type: 'sphere3d', parentId: 'view', layerOrder: 0, props: { clearcoat: 1, material: { color: '#ff0000', coat: { amout: 1 } } } };
        const file = withNodes(dir, 'old3d.json', [view, ball], [{ id: 'dull', type: 'materialTo', targetId: 'ball', at: 0, duration: 1, args: { clearcoat: 0 } }]);
        const checked = await run(['check', file, '--cwd', dir, '--no-layout']);
        const doc = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
        const at = `tracks[0].clip.nodes[${doc.tracks[0].clip.nodes.length - 1}]`;
        const issues = (checked.json as { issues: Array<{ severity: string; path: string; message: string }> }).issues.filter((i) => /It is left out/.test(i.message));
        expect(issues.map((i) => [i.severity, i.path, i.message.replace(/command [^)]+/, 'command')])).toEqual([
            ['warning', at, '"sphere3d" (node ball) has no `clearcoat`: it is now `material: { coat: { amount } }`. It is left out.'],
            ['warning', at, '"sphere3d" (node ball), `material.color`: A material has no `color`: a surface\'s colour is `fill`. It is left out.'],
            ['warning', at, '"sphere3d" (node ball), `material.coat.amout`: `coat` has no `amout`: did you mean `amount`? It is left out.'],
            ['warning', expect.stringMatching(/commands\[\d+\]$/), '"materialTo" (command) has no `clearcoat`: it is now `material: { coat: { amount } }`. It is left out.'],
        ]);
        if (!canRender) return;
        const still = await run(['still', file, '--cwd', dir, '--at', '0', '--scale', '0.1', ...SOFTWARE]);
        expect(still.code).toBe(0);
        const told = (still.json as { messages: Array<{ text: string }> }).messages.map((m) => m.text);
        for (const word of ['clearcoat`: it is now', 'color`: a surface', 'amout`']) expect(told.filter((text) => text.includes(`no \`${word}`) && !text.includes('materialTo'))).toHaveLength(1);
    });

    it('fails check on an alignment that is not one of the nine names, and names the right one', async () => {
        const file = path.join(root, 'demo', 'video.json');
        const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
        doc.tracks[0].clip.nodes[1].props.pivot = 'bottom';
        doc.tracks[0].clip.commands.push({ id: 'turn', type: 'rotateTo', targetId: 'title', at: 1, duration: 1, args: { rotation: 10, pivot: 'top-left' } });
        fs.writeFileSync(path.join(root, 'demo', 'pivot.json'), JSON.stringify(doc));
        const checked = await run(['check', 'pivot.json', '--cwd', path.join(root, 'demo')]);
        expect(checked.code).toBe(1);
        const issues = (checked.json as { issues: Array<{ path: string; severity: string; fix?: string }> }).issues;
        expect(issues).toContainEqual(expect.objectContaining({ path: 'tracks[0].clip.nodes[1].props.pivot', severity: 'error', fix: 'Use "bottomCenter".' }));
        expect(issues).toContainEqual(expect.objectContaining({ path: 'tracks[0].clip.commands[1].args.pivot', fix: 'Use "topLeft".' }));
    });

    it('warns when a moveTo path is written in the unit box a path node uses', async () => {
        const file = path.join(root, 'demo', 'video.json');
        const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
        doc.tracks[0].clip.commands.push({ id: 'walk', type: 'moveTo', targetId: 'title', at: 1, duration: 1, args: { path: 'M -0.5 0 L 0.5 0' } });
        doc.tracks[0].clip.commands.push({ id: 'walk2', type: 'moveTo', targetId: 'title', at: 2, duration: 1, args: { path: 'M -300 0 L 300 0' } });
        fs.writeFileSync(path.join(root, 'demo', 'walk.json'), JSON.stringify(doc));
        const checked = await run(['check', 'walk.json', '--cwd', path.join(root, 'demo')]);
        const issues = (checked.json as { issues: Array<{ path: string; severity: string }> }).issues;
        expect(issues).toContainEqual(expect.objectContaining({ path: 'tracks[0].clip.commands[1].args.path', severity: 'warning' }));
        expect(issues.some((i) => i.path === 'tracks[0].clip.commands[2].args.path')).toBe(false);
    });

    it('warns of what a 3D stage leaves out, and says what it takes', async () => {
        const doc = {
            kind: 'project', name: 'Stage', fps: 30, viewport: { width: 640, height: 360 },
            tracks: [{ id: 's', duration: 1, clip: { kind: 'composition', commands: [], nodes: [
                { id: '', type: 'canvas2d', parentId: null, layerOrder: 0, props: {} },
                { id: 'stage', type: 'canvas3d', parentId: null, layerOrder: 1, props: { environment: { type: 'hdri' }, post: [{ type: 'bloom', intensity: 2 }, { type: 'vignette' }] } },
            ] } }],
        };
        fs.writeFileSync(path.join(root, 'demo', 'stage.json'), JSON.stringify(doc));
        const checked = await run(['check', 'stage.json', '--cwd', path.join(root, 'demo')]);
        expect(checked.code).toBe(0);
        const said = (checked.json as { issues: Array<{ severity: string; path: string; message: string }> }).issues.filter((i) => i.path === 'tracks[0].clip.nodes[1]');
        expect(said.map((i) => i.severity)).toEqual(said.map(() => 'warning'));
        for (const about of [/`environment`: its `type` is one of studio, image, shader, not "hdri"/, /`post\[0\]\.intensity`/, /`post\[1\]/]) {
            expect(said.map((i) => i.message)).toContainEqual(expect.stringMatching(about));
        }
    });

    it('describes a node type by what it adds to the base every 2D node shares', async () => {
        type Described = { base?: string; properties: Record<string, unknown>; commands: Record<string, unknown> };
        const text = await run(['nodes', 'text']);
        expect(text.code).toBe(0);
        const own = text.json as Described;
        expect(own.base).toBe('node2d');
        expect(Object.keys(own.properties)).toEqual(expect.arrayContaining(['text', 'fill', 'stroke', 'start', 'end', 'fontSize']));
        expect(own.properties).not.toHaveProperty('x');
        expect(own.commands).not.toHaveProperty('moveTo');
        expect(own.commands).toHaveProperty('progressTo');

        const { bases } = (await run(['nodes', 'base'])).json as { bases: Record<string, Described> };
        expect(Object.keys(bases)).toEqual(['node2d', 'node3d', 'audio']);
        expect(bases.node2d.properties).toHaveProperty('x');
        expect(bases.node2d.commands).toHaveProperty('moveTo');
        expect(bases.node3d.properties).toHaveProperty('z');
        // The base and the type together are the whole of it, which --all still gives.
        const all = (await run(['nodes', 'text', '--all'])).json as Described;
        expect(all.base).toBeUndefined();
        expect(Object.keys(all.properties).sort()).toEqual([...new Set([...Object.keys(bases.node2d.properties), ...Object.keys(own.properties)])].sort());
        expect(Object.keys(all.commands).sort()).toEqual([...new Set([...Object.keys(bases.node2d.commands), ...Object.keys(own.commands)])].sort());

        const listed = (await run(['nodes'])).json as { bases: object; nodes: Array<{ key: string; base: string; commands: string[] }> };
        expect(listed.bases).toEqual(bases);
        const rect = listed.nodes.find((n) => n.key === 'rect');
        expect(rect).toMatchObject({ base: 'node2d', commands: expect.arrayContaining(['progressTo']) });
        expect(rect?.commands).not.toContain('moveTo');
    });

    it("tells how a 3D node's values are written", async () => {
        const stage = await run(['nodes', 'canvas3d']);
        const { values } = stage.json as { values: Record<string, { types: Record<string, string[]>; fields: Record<string, string> }> };
        expect(values.lighting3d.types.shader).toEqual(['source', 'uniforms', 'textures', 'buffers']);
        expect(values.post3d.fields.source).toContain('fn post');
        expect((await run(['nodes', 'rect'])).json).not.toHaveProperty('values');
    });

    it('writes --json output on one line', async () => {
        let out = '';
        await main(['nodes', 'rect', '--json'], { out: (t) => (out += t), err: () => undefined }, { ...process.env, MOTIONSCRIPT_HOME: home });
        expect(out).not.toContain('\n');
        expect(JSON.parse(out)).toMatchObject({ key: 'rect' });
    });

    it('sums the machine up under doctor --json, in full with --verbose', async () => {
        const summary = (await run(['doctor'])).json;
        expect(Object.keys(summary)).toEqual(['version', 'ok', 'stills', 'video', 'node', 'gpu', 'ffmpeg', 'problems', 'editors']);
        expect(summary.node).toBe(process.versions.node);
        expect(summary.ok).toBe((summary.problems as unknown[]).length === 0);
        const full = (await run(['doctor', '--verbose'])).json;
        expect(full).toHaveProperty('checks');
        expect(full).toHaveProperty('project');
        expect(JSON.stringify(summary).length).toBeLessThan(JSON.stringify(full).length);
    });

    it('reports the editors it can reach (none here)', async () => {
        expect(await run(['editors'])).toMatchObject({ code: 0, json: { editors: [] } });
    });

    it('updates the project a document became instead of importing a copy, and pulls it back', async () => {
        const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
        const server = http.createServer((req, res) => {
            let raw = '';
            req.on('data', (c: Buffer) => (raw += c));
            req.on('end', () => {
                const body = raw ? JSON.parse(raw) as Record<string, unknown> : {};
                calls.push({ url: req.url ?? '', body });
                const json = (status: number, value: unknown) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));
                if (req.url === '/status') return json(200, { ready: true });
                if (req.url === '/open') {
                    if (body.into === 'gone') return json(404, { error: 'No such project.', code: 'PROJECT_NOT_FOUND' });
                    return json(200, body.into ? { projectId: body.into, name: 'Demo', updated: true } : { projectId: 'p1', name: 'Demo' });
                }
                if (req.url === '/export') {
                    fs.writeFileSync(String(body.path), '{"kind":"project","name":"Demo","tracks":[]}');
                    return json(200, { projectId: 'p1', name: 'Demo', kind: 'video', files: [], missingFonts: ['Lobster'] });
                }
                json(404, { error: 'Unknown surface.' });
            });
        });
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
        const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        fs.mkdirSync(path.join(home, 'editors'), { recursive: true });
        fs.writeFileSync(path.join(home, 'editors', 'test.json'), JSON.stringify({ protocol: 1, id: 'test.editor', name: 'Test Editor', running: { pid: process.pid, token: 't', status: `${base}/status`, open: `${base}/open` } }));
        const cwd = path.join(root, 'demo');
        const doc = path.join(cwd, 'video.json');
        try {
            expect(await run(['open', '--cwd', cwd])).toMatchObject({ code: 0, json: { projectId: 'p1', updated: false } });
            expect(calls.at(-1)).toEqual({ url: '/open', body: { path: doc } });
            expect(await run(['open', '--cwd', cwd])).toMatchObject({ code: 0, json: { projectId: 'p1', updated: true } });
            expect(calls.at(-1)?.body).toEqual({ path: doc, into: 'p1' });
            await run(['open', '--new', '--cwd', cwd]);
            expect(calls.at(-1)?.body).toEqual({ path: doc, new: true });

            const link = path.join(cwd, '.motionscript', 'editor.json');
            const links = JSON.parse(fs.readFileSync(link, 'utf8'));
            links.documents['video.json'].projectId = 'gone';
            fs.writeFileSync(link, JSON.stringify(links));
            const gone = await run(['open', '--cwd', cwd]);
            expect(gone).toMatchObject({ code: 1, json: { error: {
                code: 'LINK_GONE',
                message: 'The project this document is linked to (gone) is not in Test Editor\'s open workspace; nothing was imported.',
                fix: 'Run `motionscript open --into <projectId>` to update another project (the editor\'s project_list tool lists them), or `motionscript open --new` to import a new copy.',
                projectId: 'gone',
            } } });
            expect(calls.at(-1)).toEqual({ url: '/open', body: { path: doc, into: 'gone' } });
            expect(await run(['open', '--new', '--cwd', cwd])).toMatchObject({ code: 0, json: { projectId: 'p1', updated: false } });

            const before = fs.readFileSync(doc, 'utf8');
            const pulled = await run(['pull', '--cwd', cwd]);
            expect(pulled).toMatchObject({ code: 0, json: { projectId: 'p1', missingFonts: ['Lobster'] } });
            expect(calls.at(-1)).toEqual({ url: '/export', body: { path: doc, projectId: 'p1' } });
            expect(fs.readFileSync(path.join(cwd, '.motionscript', 'video.before-pull.json'), 'utf8')).toBe(before);
            fs.writeFileSync(doc, before);
        } finally {
            fs.rmSync(path.join(home, 'editors', 'test.json'));
            await new Promise<void>((resolve) => server.close(() => resolve()));
        }
    });

    it('imports nothing for an unlinked document the editor already has a project of that name for, until --into or --new', async () => {
        const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
        const candidates = [{ id: 'p7', name: 'Demo', kind: 'video', updatedAt: '2026-12-12T10:00:00Z' }];
        const editor = await serveEditors(calls, (_prefix, body) => {
            if (body.into) return [200, { projectId: body.into, name: 'Demo', updated: true }];
            if (body.new) return [200, { projectId: 'p8', name: 'Demo' }];
            return [409, { error: 'A design named "Demo" already exists.', code: 'NOT_LINKED', candidates: [...candidates, { id: 7 }] }];
        });
        const cwd = path.join(root, 'demo');
        const doc = path.join(cwd, withNodes(cwd, 'dupe.json', []));
        try {
            const refused = await run(['open', 'dupe.json', '--cwd', cwd]);
            expect(refused).toMatchObject({
                code: 1,
                json: { error: { code: 'NOT_LINKED', fix: 'Run `motionscript open --into <projectId>` with one of the candidates\' ids to update it, or `motionscript open --new` to import a separate copy.', candidates } },
            });
            expect((refused.json.error as { message: string }).message).toContain('- p7 "Demo" (video, updated 2026-12-12T10:00:00Z)');
            expect(calls.at(-1)).toEqual({ url: '/dev/open', body: { path: doc } });
            expect(fs.existsSync(path.join(cwd, '.motionscript', 'editor.json')) && readLinksFile(cwd).documents['dupe.json']).toBeFalsy();

            expect(await run(['open', 'dupe.json', '--into', 'p7', '--cwd', cwd])).toMatchObject({ code: 0, json: { projectId: 'p7', updated: true } });
            expect(await run(['open', 'dupe.json', '--cwd', cwd])).toMatchObject({ code: 0, json: { projectId: 'p7', updated: true } });
            expect(calls.at(-1)?.body).toEqual({ path: doc, into: 'p7' });
            expect(await run(['open', 'dupe.json', '--new', '--cwd', cwd])).toMatchObject({ code: 0, json: { projectId: 'p8', updated: false } });
            expect(calls.at(-1)?.body).toEqual({ path: doc, new: true });
        } finally {
            await editor.close();
        }
    });

    it('keeps one link per editor and workspace, and reads a link file an earlier CLI wrote', async () => {
        const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
        const workspace: Record<string, string> = { dev: 'w1', rel: 'w1' };
        let imports = 0;
        const editor = await serveEditors(calls, (prefix, body) => (body.into ? [200, { projectId: body.into, updated: true }] : [200, { projectId: `${prefix}-${++imports}` }]), workspace);
        const cwd = path.join(root, 'demo');
        const doc = path.join(cwd, withNodes(cwd, 'both.json', []));
        const open = async (id: string, file = 'both.json') => (await run(['open', file, '--editor', id, '--cwd', cwd])).json;
        try {
            expect(await open('dev')).toMatchObject({ projectId: 'dev-1', updated: false });
            expect(await open('rel')).toMatchObject({ projectId: 'rel-2', updated: false });
            expect(calls.at(-1)).toEqual({ url: '/rel/open', body: { path: doc } });
            expect(await open('dev')).toMatchObject({ projectId: 'dev-1', updated: true });
            expect(await open('rel')).toMatchObject({ projectId: 'rel-2', updated: true });
            workspace.dev = 'w2';
            expect(await open('dev')).toMatchObject({ projectId: 'dev-3', updated: false });
            expect(readLinksFile(cwd).links['both.json'].map((l) => [l.editor, l.workspace, l.projectId])).toEqual([
                ['dev', 'w1', 'dev-1'],
                ['rel', 'w1', 'rel-2'],
                ['dev', 'w2', 'dev-3'],
            ]);

            const file = readLinksFile(cwd);
            file.documents['old.json'] = { editor: 'dev', projectId: 'legacy', updatedAt: '2026-11-01T00:00:00.000Z' };
            fs.writeFileSync(path.join(cwd, '.motionscript', 'editor.json'), JSON.stringify(file));
            const old = path.join(cwd, withNodes(cwd, 'old.json', []));
            expect(await open('dev', 'old.json')).toMatchObject({ projectId: 'legacy', updated: true });
            expect(calls.at(-1)).toEqual({ url: '/dev/open', body: { path: old, into: 'legacy' } });
            expect(readLinksFile(cwd).links['old.json']).toEqual([expect.objectContaining({ editor: 'dev', workspace: 'w2', projectId: 'legacy' })]);
        } finally {
            await editor.close();
        }
    });

    it('links by the workspace id an editor reports as { id, name }, so the next open updates in place', async () => {
        const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
        let imports = 0;
        const editor = await serveEditors(
            calls,
            (prefix, body) => (body.into ? [200, { projectId: body.into, updated: true }] : [200, { projectId: `${prefix}-${++imports}` }]),
            { dev: { id: 'w-channel', name: 'Workspace' } },
        );
        const cwd = path.join(root, 'demo');
        withNodes(cwd, 'shaped.json', []);
        try {
            expect((await run(['open', 'shaped.json', '--editor', 'dev', '--cwd', cwd])).json).toMatchObject({ projectId: 'dev-1', updated: false });
            expect(readLinksFile(cwd).documents['shaped.json']).toMatchObject({ editor: 'dev', workspace: 'w-channel', projectId: 'dev-1' });
            expect((await run(['open', 'shaped.json', '--editor', 'dev', '--cwd', cwd])).json).toMatchObject({ projectId: 'dev-1', updated: true });
            expect(calls.at(-1)?.body).toMatchObject({ into: 'dev-1' });
        } finally {
            await editor.close();
        }
    });

    it('says what of the document is drawn without, as `check` does, and opens it', async () => {
        const editor = await serveEditors([], () => [200, { projectId: 'p' }], { dev: { id: 'w', name: 'Workspace' } });
        const cwd = path.join(root, 'demo');
        withNodes(cwd, 'warned.json', [{ id: 'stage', type: 'canvas3d', parentId: null, layerOrder: 0, props: { aperture: 2 } }]);
        try {
            const opened = await run(['open', 'warned.json', '--editor', 'dev', '--cwd', cwd]);
            expect(opened).toMatchObject({ code: 0, json: { projectId: 'p', warnings: [{ severity: 'warning', message: expect.stringContaining('it is `fStop`') }] } });
        } finally {
            await editor.close();
        }
    });

    it('imports only into an editor with the --workspace asked for open, and names what is open otherwise', async () => {
        const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
        const workspaces: Record<string, unknown> = { dev: { id: 'w-home', name: 'Home' }, rel: { id: 'w-channel', name: 'Workspace' } };
        const editor = await serveEditors(calls, (prefix) => [200, { projectId: `${prefix}-p` }], workspaces);
        const cwd = path.join(root, 'demo');
        withNodes(cwd, 'placed.json', []);
        const folder = path.join(root, 'Channel', 'Workspace');
        writeFiles(folder, { 'workspace.json': JSON.stringify({ $format: 'motionscript/workspace', id: 'w-channel', name: 'Workspace' }) });
        try {
            expect((await run(['open', 'placed.json', '--workspace', folder, '--cwd', cwd])).json).toMatchObject({ editor: { id: 'rel' }, projectId: 'rel-p' });
            expect(calls.at(-1)?.url).toBe('/rel/open');

            workspaces.rel = { id: 'w-other', name: 'Other' };
            const before = calls.length;
            const refused = await run(['open', 'placed.json', '--workspace', 'Workspace', '--cwd', cwd]);
            expect(refused).toMatchObject({ code: 1, json: { error: { code: 'WRONG_WORKSPACE', fix: expect.stringMatching(/open "Workspace"/) } } });
            expect((refused.json.error as { message: string }).message).toMatch(/has "Home" open, not "Workspace"; nothing was imported/);
            expect(calls.length).toBe(before);

            expect((await run(['open', 'placed.json', '--workspace', 'home', '--cwd', cwd])).json).toMatchObject({ editor: { id: 'dev' } });
        } finally {
            await editor.close();
        }
    });

    it('opens a project with components only in an editor that imports them, and pulls back the ones it wrote', async () => {
        let features: string[] = [];
        const calls: string[] = [];
        const server = http.createServer((req, res) => {
            let raw = '';
            req.on('data', (c: Buffer) => (raw += c));
            req.on('end', () => {
                calls.push(req.url ?? '');
                const json = (status: number, value: unknown) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));
                if (req.url === '/status') return json(200, { ready: true, features });
                if (req.url === '/open') return json(200, { projectId: 'c1', name: 'Gauges' });
                if (req.url === '/export') {
                    fs.writeFileSync(String((JSON.parse(raw) as { path: string }).path), fs.readFileSync(path.join(dir, '.motionscript', 'video.before-pull.json')));
                    return json(200, { projectId: 'c1', name: 'Gauges', files: [], missingFonts: [], components: [{ slug: 'fuel-gauge', key: 'fuelGauge' }, { slug: 7 }] });
                }
                json(404, { error: 'Unknown surface.' });
            });
        });
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
        const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        fs.mkdirSync(path.join(home, 'editors'), { recursive: true });
        fs.writeFileSync(path.join(home, 'editors', 'test.json'), JSON.stringify({ protocol: 1, id: 'test.editor', name: 'Test Editor', version: '1.8.0', running: { pid: process.pid, token: 't', status: `${base}/status`, open: `${base}/open` } }));
        const dir = path.join(root, 'gauges');
        await run(['init', dir, '--name', 'Gauges']);
        await run(['init', '--component', 'Fuel gauge', '--cwd', dir]);
        try {
            const refused = await run(['open', '--cwd', dir]);
            expect(refused).toMatchObject({ code: 1, json: { error: { code: 'NOT_SUPPORTED', message: 'Test Editor 1.8.0 can\'t import this project\'s components.', fix: 'Update Test Editor, or remove components/ to open the rest.' } } });
            expect(calls).not.toContain('/open');
            expect(fs.existsSync(path.join(dir, '.motionscript', 'editor.json'))).toBe(false);

            features = ['components'];
            expect(await run(['open', '--cwd', dir])).toMatchObject({ code: 0, json: { projectId: 'c1' } });

            const pulled = await run(['pull', '--cwd', dir]);
            expect(pulled).toMatchObject({ code: 0, json: { components: [{ slug: 'fuel-gauge', key: 'fuelGauge' }] } });
            expect((pulled.json as { components: unknown[] }).components).toHaveLength(1);
            let out = '';
            await main(['pull', '--cwd', dir], { out: (t) => (out += t), err: () => undefined }, { ...process.env, MOTIONSCRIPT_HOME: home });
            expect(out).toContain('Wrote components/fuel-gauge/ (the "fuelGauge" node type).');
        } finally {
            fs.rmSync(path.join(home, 'editors', 'test.json'));
            await new Promise<void>((resolve) => server.close(() => resolve()));
        }
    });

    it('compiles a component in components/, with nothing installed, and lists it as the project\'s own', async () => {
        const dir = path.join(root, 'parts');
        await run(['init', dir, '--name', 'Parts']);
        const made = await run(['init', '--component', 'Fuel gauge', '--cwd', dir]);
        expect(made).toMatchObject({ code: 0, json: { component: { slug: 'fuel-gauge', key: 'fuelGauge' } } });
        expect(fs.existsSync(path.join(dir, 'node_modules'))).toBe(false);
        expect(await run(['init', '--component', 'Fuel gauge', '--cwd', dir])).toMatchObject({ code: 1, json: { error: { code: 'ALREADY_EXISTS' } } });

        const doc = withNodes(dir, 'video.json', [{ id: 'gauge', type: 'fuelGauge', parentId: null, layerOrder: 2, props: { width: 600, height: 40, fill: '#4f8cff' } }],
            [{ id: 'gauge-up', type: 'levelTo', targetId: 'gauge', at: 0.5, duration: 0.5, args: { level: 1 } }]);
        expect(await run(['check', doc, '--cwd', dir])).toMatchObject({ code: 0, json: { ok: true, warnings: 0 } });
        const listed = await run(['nodes', '--cwd', dir]);
        expect((listed.json as { nodes: Array<{ key: string; origin?: string; commands: string[] }> }).nodes).toContainEqual(expect.objectContaining({ key: 'fuelGauge', origin: 'components/fuel-gauge', commands: expect.arrayContaining(['levelTo']) }));
        expect((await run(['nodes', 'fuelGauge', '--cwd', dir])).json).toMatchObject({ key: 'fuelGauge', origin: 'components/fuel-gauge' });
    });

    it('bundles a component of several files, one wrapping a formula, and draws the formula itself', async (context) => {
        const dir = path.join(root, 'parts');
        writeFiles(path.join(dir, 'components', 'big-square'), {
            'node.tsx': [
                'import { component2d } from "@motionscript/sdk/v1";',
                'import { Latex } from "@motionscript/math/v1";',
                'import { FORMULA } from "./lib/data";',
                'import palette from "./palette.json";',
                '',
                'export default component2d({',
                '    key: "bigSquare",',
                '    children: () => [Latex({ latex: FORMULA, fontSize: 300, fill: palette.ink })],',
                '});',
            ].join('\n'),
            'lib/data.ts': 'export const FORMULA = "\\\\blacksquare";\n',
            'palette.json': '{ "ink": "#ff0000" }\n',
        });
        const doc = withNodes(dir, 'square.json', [{ id: 'square', type: 'bigSquare', parentId: null, layerOrder: 3, props: { width: 400, height: 400, x: 500, y: 0 } }]);
        expect(await run(['check', doc, '--cwd', dir])).toMatchObject({ code: 0, json: { ok: true } });
        expect(fs.readdirSync(path.join(dir, '.motionscript', 'cache', 'components')).length).toBeGreaterThanOrEqual(2);
        if (!canRender) context.skip();
        const stills = await run(['still', doc, '--at', 'last', '--scale', '0.5', '--cwd', dir, ...SOFTWARE]);
        expect(stills.code).toBe(0);
        const file = (stills.json as { stills: Array<{ file: string }> }).stills[0].file;
        // A formula built on a second copy of core would draw as a bare placeholder: the glyph is red, the box's corner is not.
        const [r, g, b] = pixelOf(file, 730, 270);
        expect(r).toBeGreaterThan(200);
        expect(Math.max(g, b)).toBeLessThan(60);
        expect(pixelOf(file, 636, 176)[0]).toBeLessThan(60);
    });

    it('gives a kit\'s parts one copy of the code they share, so a curve finds its graph', async (context) => {
        const dir = path.join(root, 'plots');
        await run(['init', dir, '--name', 'Plots']);
        const kit = path.join(dir, 'components', 'plots');
        writeFiles(kit, {
            'shared/frame.ts': 'import { createContext } from "@motionscript/sdk/v1";\nimport { SCALE } from "./scale";\nexport const Frame = createContext<{ scale: number } | null>(null);\nexport const frameOf = (scale: number) => ({ scale: scale * SCALE });\n',
            'shared/scale.ts': 'export const SCALE = 2;\n',
            'graph/node.tsx': 'import { component2d, provides } from "@motionscript/sdk/v1";\nimport { Frame, frameOf } from "../shared/frame";\n\nexport default component2d({ key: "plotGraph", state: { unit: 50 }, provide: (state) => [provides(Frame, frameOf(state.unit))] });\n',
            'curve/node.tsx': 'import { component2d, Graphics2D, Types } from "@motionscript/sdk/v1";\nimport { side } from "./parts/side";\n\nexport default component2d({ key: "plotCurve", state: { side: Types.number(0, { private: true, inherit: side }) }, render: (ctx, { side }) => { ctx.draw(new Graphics2D().rect({ width: side, height: side }).fill("#ff0000")); } });\n',
            'curve/parts/side.ts': 'import { Frame } from "../../shared/frame";\nexport const side = (use: (token: typeof Frame) => { scale: number } | null) => use(Frame)?.scale ?? 0;\n',
        });
        const doc = withNodes(dir, 'video.json', [
            { id: 'graph', type: 'plotGraph', parentId: null, layerOrder: 5, props: { width: 400, height: 400 } },
            { id: 'curve', type: 'plotCurve', parentId: 'graph', layerOrder: 0, props: { width: 200, height: 200 } },
        ]);
        expect(await run(['check', doc, '--cwd', dir])).toMatchObject({ code: 0, json: { ok: true } });
        expect((await run(['nodes', 'plotCurve', '--cwd', dir])).json).toMatchObject({ origin: 'components/plots/curve' });
        if (canRender) {
            const stills = await run(['still', doc, '--at', 'last', '--scale', '0.5', '--cwd', dir, ...SOFTWARE]);
            const file = (stills.json as { stills: Array<{ file: string }> }).stills[0].file;
            // 100 a side, drawn at half: red in the middle, the background 30 out.
            expect(pixelOf(file, 480, 270)[0]).toBeGreaterThan(200);
            expect(pixelOf(file, 510, 270)[0]).toBeLessThan(100);
        }

        writeFiles(kit, { 'shared/scale.ts': 'export const SCALE = ;\n', 'curve/parts/side.ts': 'export { axis } from "../../shared/axis";\n' });
        const issues = issuesOf(await run(['check', doc, '--cwd', dir]));
        expect(issues.filter((issue) => issue.path.startsWith('components/plots/shared/scale.ts:1'))).toHaveLength(1);
        expect(issues).toContainEqual(expect.objectContaining({ path: expect.stringMatching(/^components\/plots\/curve\/parts\/side\.ts:1:/), message: expect.stringMatching(/is not in plots\/shared\/, the code these components share/) }));
        if (!canRender) context.skip();
    });

    it('draws a picture a component keeps beside its source', async (context) => {
        const dir = path.join(root, 'parts');
        const assets = path.join(dir, 'components', 'badge', 'assets');
        writeFiles(path.join(dir, 'components', 'badge'), {
            'node.tsx': [
                'import { component2d, Rect } from "@motionscript/sdk/v1";',
                'import logo from "./assets/logo.png";',
                'export default component2d({',
                '    key: "badge",',
                '    children: () => [Rect({ fill: { type: "image", src: logo, fit: "fill" }, width: "fill", height: "fill" })],',
                '});',
            ].join('\n'),
        });
        fs.mkdirSync(assets, { recursive: true });
        fs.writeFileSync(path.join(assets, 'logo.png'), encodePng(new Uint8Array(8 * 8 * 4).map((_, i) => (i % 4 === 0 || i % 4 === 3 ? 255 : 0)), 8, 8));
        const doc = withNodes(dir, 'badge.json', [{ id: 'badge', type: 'badge', parentId: null, layerOrder: 3, props: { width: 400, height: 400, x: 0, y: 0 } }]);
        expect(await run(['check', doc, '--cwd', dir])).toMatchObject({ code: 0, json: { ok: true } });
        if (!canRender) context.skip();
        const stills = await run(['still', doc, '--at', 'last', '--scale', '0.5', '--cwd', dir, ...SOFTWARE]);
        expect(stills.code).toBe(0);
        const file = (stills.json as { stills: Array<{ file: string }> }).stills[0].file;
        const [r, g, b] = pixelOf(file, 480, 270);
        expect(r).toBeGreaterThan(200);
        expect(Math.max(g, b)).toBeLessThan(60);
    });

    it('draws a component made of a solid, and says which step of a wrong one is wrong', async (context) => {
        if (!canRender) context.skip();
        const dir = path.join(root, 'solids');
        await run(['init', dir, '--name', 'Solids']);
        const tower = (key: string, bevel: string) => [
            'import { component3d, Graphics3D, Solid, Types } from "@motionscript/sdk/v1";',
            'export default component3d({',
            `    key: "${key}",`,
            '    state: { floors: Types.number(2) },',
            '    render: (ctx, { floors }) => {',
            '        const windows = Solid.box({ width: 0.4, height: 0.4, depth: 0.5, position: [0, 0.5, 0.5], part: "glass" }).named("window").array({ count: floors, step: [0, 1, 0] });',
            '        const wall = Solid.box({ width: 1, height: floors, depth: 1, position: [0, floors / 2, 0] });',
            `        ctx.draw(new Graphics3D().mesh(wall.subtract(windows)${bevel}, { material: { lighting: { type: "unlit" } }, fill: "#ff0000", parts: { glass: { fill: "#0000ff" } } }));`,
            '    },',
            '});',
        ].join('\n');
        writeFiles(path.join(dir, 'components'), { 'tower/node.tsx': tower('tower', ''), 'rough/node.tsx': tower('rough', '.bevel({ size: -1 })'), 'wrong/node.tsx': tower('wrong', '.shell({ wall: 0.1 })') });
        const stage = (type: string) => [
            { id: 'stage', type: 'canvas3d', parentId: null, layerOrder: 3, props: { width: 1920, height: 1080, fill: '#000000', orbit: 90, elevation: 0, distance: 12, fov: 45, target: [0, 1.5, 0] } },
            { id: 'it', type, parentId: 'stage', layerOrder: 0, props: { floors: 3 } },
        ];
        const good = withNodes(dir, 'tower.json', stage('tower'));
        expect(issuesOf(await run(['check', good, '--cwd', dir, ...SOFTWARE])).filter((i) => /solid/i.test(i.message))).toEqual([]);
        const stills = await run(['still', good, '--at', 'last', '--scale', '0.25', '--cwd', dir, ...SOFTWARE]);
        const { file } = (stills.json as { stills: Array<{ file: string }> }).stills[0];
        expect(pixelOf(file, 240, 135)[2]).toBeGreaterThan(150);
        const at = expect.stringMatching(/^tracks\[0\]\.clip\.nodes\[\d+\]$/);
        const doc = JSON.parse(fs.readFileSync(path.join(dir, 'video.json'), 'utf8'));
        fs.writeFileSync(path.join(dir, 'empty.json'), JSON.stringify(doc));
        const project = (name: string, type: string) => {
            fs.copyFileSync(path.join(dir, 'empty.json'), path.join(dir, 'video.json'));
            return withNodes(dir, name, stage(type));
        };

        // A step that only finishes the solid: the rest is drawn, and it is told.
        const rough = project('rough.json', 'rough');
        const roughSays = /A solid is drawn without one step: bevel, size: a bevel has no `size`/;
        const looked = await run(['check', rough, '--cwd', dir, ...SOFTWARE]);
        expect(issuesOf(looked)).toContainEqual(expect.objectContaining({ severity: 'warning', path: at, message: expect.stringMatching(roughSays) }));
        const roughStill = await run(['still', rough, '--at', 'last', '--scale', '0.25', '--cwd', dir, ...SOFTWARE]);
        expect(roughStill).toMatchObject({ code: 0, json: { complete: false, notDrawn: [expect.objectContaining({ nodeId: 'it', lacks: 'detail' }), expect.objectContaining({ lacks: 'detail', message: expect.stringMatching(roughSays) })] } });
        expect(pixelOf((roughStill.json as { stills: Array<{ file: string }> }).stills[0].file, 240, 135)[2]).toBeGreaterThan(150);

        // Any other: the object is missing, which no command passes off as a success.
        const wrong = project('wrong.json', 'wrong');
        const said = [expect.objectContaining({ nodeId: 'it', lacks: 'object' }), expect.objectContaining({ lacks: 'object', message: expect.stringMatching(/^A solid is missing from the picture: shell, wall: a shell has no `wall`/) })];
        const checked = await run(['check', wrong, '--cwd', dir, ...SOFTWARE]);
        expect(checked.code).toBe(1);
        expect(issuesOf(checked)).toContainEqual(expect.objectContaining({ severity: 'error', path: at, message: expect.stringMatching(/A solid is missing from the picture: shell/) }));
        expect(await run(['still', wrong, '--at', 'mid', '--scale', '0.25', '--cwd', dir, ...SOFTWARE])).toMatchObject({ code: 3, json: { stills: [expect.anything()], complete: false, notDrawn: said } });
        expect(await run(['filmstrip', wrong, '--every', '3', '--cwd', dir, ...SOFTWARE])).toMatchObject({ code: 3, json: { notDrawn: said } });
        expect(await run(['compare', wrong, '--reference', file, '--cwd', dir, ...SOFTWARE])).toMatchObject({ code: 1, json: { error: { code: 'NOTHING_TO_SHOW', notDrawn: said } } });
        let out = '';
        await main(['still', wrong, '--at', 'last', '--scale', '0.25', '--cwd', dir, ...SOFTWARE], { out: (t) => (out += t), err: () => {} }, process.env);
        expect(out).toMatch(/NOT COMPLETE: an object is missing from the picture:\n✗ it: A solid is missing from the picture: shell/);

        // Nor a component that doesn't load, nor a type there isn't.
        writeFiles(path.join(dir, 'components'), { 'broken/node.tsx': 'import { x } from "./gone";\nimport { component3d } from "@motionscript/sdk/v1";\nexport default component3d({ key: "broken", render: () => x });' });
        const still = async (type: string) => run(['still', project(`${type}.json`, type), '--at', 'first', '--scale', '0.25', '--force', '--cwd', dir, ...SOFTWARE]);
        expect(await still('broken')).toMatchObject({ code: 3, json: { notDrawn: [{ nodeId: 'it', lacks: 'object', message: expect.stringMatching(/^The component "broken" does not load\. components\/broken\/node\.tsx:1:\d+: /) }] } });
        expect(await still('towr')).toMatchObject({ code: 3, json: { notDrawn: [{ nodeId: 'it', lacks: 'object', message: 'There is no node type "towr": `motionscript nodes` lists them.' }] } });
    });

    it('starts a 3D component with a stage and lights around it, which draws as it is', async (context) => {
        const dir = path.join(root, 'mug');
        fs.mkdirSync(dir);
        const made = await run(['init', '--component', 'Coffee mug', '--3d', '--size', '640x360', '--cwd', dir]);
        expect(made).toMatchObject({ code: 0, json: { component: { slug: 'coffee-mug', key: 'coffeeMug' }, document: path.join(dir, 'coffee-mug.json') } });
        expect(await run(['init', '--3d', '--cwd', dir])).toMatchObject({ code: 1, json: { error: { fix: expect.stringContaining('--component') } } });
        if (!canRender) context.skip();
        expect(issuesOf(await run(['check', 'coffee-mug.json', '--cwd', dir, ...SOFTWARE]))).toEqual([]);
        const stills = await run(['still', 'coffee-mug.json', '--at', 'first', '--scale', '1', '--cwd', dir, ...SOFTWARE]);
        expect(stills).toMatchObject({ code: 0, json: { complete: true, messages: [] } });
        const { file } = (stills.json as { stills: Array<{ file: string }> }).stills[0];
        // The glaze in the middle, the stage's grey beside it.
        const [r, g, b] = pixelOf(file, 300, 220), corner = pixelOf(file, 20, 20);
        expect(g - r).toBeGreaterThan(20);
        expect(b - r).toBeGreaterThan(20);
        expect(Math.max(...corner.slice(0, 3)) - Math.min(...corner.slice(0, 3))).toBeLessThan(12);
    });

    it('checks the files only a component names, and lets a 3D ground go on past the picture', async (context) => {
        if (!canRender) context.skip();
        const dir = path.join(root, 'named-inside');
        await run(['init', dir, '--name', 'Inside']);
        writeFiles(path.join(dir, 'components'), {
            'badge/node.tsx': [
                'import { component2d, Rect, Types } from "@motionscript/sdk/v1";',
                'export default component2d({ key: "badge", state: { size: Types.number(300) }, children: (s) => [',
                '    new Rect({ width: s.size, height: s.size, fill: { type: "image", src: "logo.png" } }),',
                '] });',
            ].join('\n'),
            'crate/node.tsx': [
                'import { component3d, Graphics3D, Solid, Types } from "@motionscript/sdk/v1";',
                'export default component3d({ key: "crate", state: { size: Types.number(1) }, render: (ctx, { size }) => {',
                '    ctx.draw(new Graphics3D().mesh(Solid.box({ width: size, height: size, depth: size }), { fill: "#c33", material: { maps: { color: "wood.png" } } }));',
                '    if (size > 1) ctx.draw(new Graphics3D().model({ src: `lid-${size}.glb` }));',
                '} });',
            ].join('\n'),
        });
        const file = withNodes(dir, 'inside.json', [
            { id: 'badge', type: 'badge', parentId: null, layerOrder: 2, props: {} },
            { id: 'stage', type: 'canvas3d', parentId: null, layerOrder: 3, props: { width: 1920, height: 1080, distance: 4 } },
            { id: 'ground', type: 'plane3d', parentId: 'stage', layerOrder: 0, props: { width: 400, height: 400, rotation: [-90, 0, 0], position: [0, -0.5, 0] } },
            { id: 'crate', type: 'crate', parentId: 'stage', layerOrder: 1, props: { size: 2 } },
            { id: 'far', type: 'sphere3d', parentId: 'stage', layerOrder: 2, props: { radius: 0.5, position: [1.1, 0, 1.1] } },
        ]);
        const checked = await run(['check', file, '--cwd', dir, ...SOFTWARE]);
        expect(checked.code).toBe(1);
        const issues = issuesOf(checked);
        expect(issues.filter((i) => /not in public/.test(i.message)).map(({ severity, path: at, message }) => [severity, at, message]).sort()).toEqual([
            ['error', 'components/badge/node.tsx:3', 'logo.png is not in public/.'],
            ['error', 'components/crate/node.tsx:3', 'wood.png is not in public/.'],
            ['error', 'tracks[0].clip', 'lid-2.glb is not in public/.'],
        ]);
        expect(issues.filter((i) => /could not be loaded/.test(i.message))).toEqual([]);
        expect(issues.filter((i) => /cut off/.test(i.message))).toEqual([expect.objectContaining({ path: 'tracks[0].clip.nodes[6]', fix: expect.stringMatching(/^Move the camera of stage back/) })]);
    });

    it('reports every component that does not compile, load or link, by file and line, in one check', async () => {
        const dir = path.join(root, 'broken-parts');
        await run(['init', dir, '--name', 'Broken']);
        writeFiles(path.join(dir, 'components'), {
            'typo/node.tsx': 'import { component2d } from "@motionscript/sdk/v1";\n\nexport default component2d({ key: "typo", render: (ctx) => { ctx.draw( });\n',
            'lonely/node.tsx': 'import { component2d } from "@motionscript/sdk/v1";\nimport { missing } from "./nowhere";\n\nexport default component2d({ key: "lonely", render: () => missing });\n',
            'stranger/node.tsx': 'import { component2d } from "@motionscript/sdk/v1";\nimport _ from "lodash";\n\nexport default component2d({ key: "stranger", render: () => _ });\n',
            'clash/node.tsx': 'import { component2d } from "@motionscript/sdk/v1";\n\nexport default component2d({ key: "latex" });\n',
        });
        const checked = await run(['check', '--cwd', dir]);
        expect(checked.code).toBe(1);
        const issues = issuesOf(checked);
        expect(issues).toContainEqual(expect.objectContaining({ severity: 'error', path: expect.stringMatching(/^components\/typo\/node\.tsx:3:\d+$/) }));
        expect(issues).toContainEqual(expect.objectContaining({ severity: 'error', path: expect.stringMatching(/^components\/lonely\/node\.tsx:2:\d+$/), message: expect.stringMatching(/not a file of this component/) }));
        expect(issues).toContainEqual(expect.objectContaining({ severity: 'error', path: 'components/stranger/node.tsx:2', message: expect.stringMatching(/lodash/) }));
        expect(issues).toContainEqual(expect.objectContaining({ severity: 'error', path: 'components/clash/node.tsx', message: expect.stringMatching(/"latex" is already a node type/) }));
        expect(issues.filter((i) => i.path.startsWith('components/stranger')).length).toBe(1);
    });

    it('warns where a component breaks the design rules', async () => {
        const dir = path.join(root, 'lint-parts');
        await run(['init', dir, '--name', 'Lint']);
        writeFiles(path.join(dir, 'components'), {
            'dial/node.tsx': [
                'import { component2d, Types } from "@motionscript/sdk";',
                '',
                'export default component2d({',
                '    key: "dial",',
                '    state: {',
                '        showTicks: Types.boolean(true),',
                '        needleColor: "#ff0000",',
                '        lineWidth: 2,',
                '    },',
                '    commands: { set: { args: ["lineWidth"] } },',
                '});',
            ].join('\n'),
        });
        const checked = await run(['check', '--cwd', dir]);
        expect(checked.code).toBe(0);
        const paths = issuesOf(checked).filter((i) => i.severity === 'warning').map((i) => i.path);
        expect(paths).toEqual(expect.arrayContaining([
            'components/dial/node.tsx:1',
            'components/dial/node.tsx:6',
            'components/dial/node.tsx:7',
            'components/dial/node.tsx:8',
            'components/dial/node.tsx:10',
            'components/dial',
        ]));
    });

    it('warns where a track holds still too long', async () => {
        const dir = path.join(root, 'held');
        await run(['init', dir, '--name', 'Held', '--duration', '8']);
        // The starter fades its title in over 0.5-1.5 s, then holds: 5 s of 8 before the end card.
        const doc = JSON.parse(fs.readFileSync(path.join(dir, 'video.json'), 'utf8')) as { tracks: Array<{ id: string; clip: { commands: unknown[] } }> };
        const held = issuesOf(await run(['check', '--cwd', dir])).filter((i) => /nothing moves/.test(i.message));
        expect(held).toEqual([expect.objectContaining({ severity: 'warning', path: 'tracks[0]', message: expect.stringContaining(`on track ${doc.tracks[0].id}.`) })]);
        doc.tracks[0].clip.commands.push({ id: 'drift', type: 'scaleTo', targetId: 'title', at: 1.5, duration: 5, args: { scale: 1.03 } });
        fs.writeFileSync(path.join(dir, 'video.json'), JSON.stringify(doc));
        expect(issuesOf(await run(['check', '--cwd', dir])).filter((i) => /nothing moves/.test(i.message))).toEqual([]);
    });

    it('sees a hold under a slow drift with --motion, and not one an entrance breaks up', async (context) => {
        if (!canRender) context.skip();
        const dir = path.join(root, 'drift');
        await run(['init', dir, '--name', 'Drift', '--duration', '6.5']);
        type Doc = { tracks: Array<{ id: string; clip: { nodes: unknown[]; commands: unknown[] } }> };
        const doc = JSON.parse(fs.readFileSync(path.join(dir, 'video.json'), 'utf8')) as Doc;
        const clip = doc.tracks[0].clip;
        clip.nodes = [
            ...clip.nodes.filter((n) => (n as { id: string }).id === ''),
            { id: 'stage', type: 'rect', parentId: null, layerOrder: 1, props: { width: 1920, height: 1080, fill: [] } },
            { id: 'title', type: 'text', parentId: 'stage', layerOrder: 0, props: { text: 'Four million tonnes', fontSize: 110, fontWeight: 700, y: 120, fill: '#ffffff' } },
            { id: 'disc', type: 'ellipse', parentId: 'stage', layerOrder: 1, props: { width: 260, height: 260, x: -560, y: -260, fill: '#f59e0b' } },
            { id: 'head', type: 'text', parentId: null, layerOrder: 2, props: { text: 'A new heading', fontSize: 96, fontWeight: 700, y: -380, opacity: 0, fill: '#ffffff' } },
        ];
        // A 3 % drift over 4 s: every command busy, so only the picture shows the hold.
        clip.commands = [{ id: 'drift', type: 'scaleTo', targetId: 'stage', at: 0.5, duration: 4, args: { scale: 1.03 } }];
        const holds = async () => {
            fs.writeFileSync(path.join(dir, 'video.json'), JSON.stringify(doc));
            const checked = await run(['check', '--cwd', dir, '--motion', ...SOFTWARE]);
            return issuesOf(checked).filter((i) => /nothing moves/.test(i.message));
        };
        expect(await holds()).toEqual([expect.objectContaining({ path: 'tracks[0]', message: expect.stringMatching(/^From 0\.00s to 5\.00s .* on track /) })]);
        expect(issuesOf(await run(['check', '--cwd', dir])).filter((i) => /nothing moves/.test(i.message))).toEqual([]);

        clip.commands.push({ id: 'head-in', type: 'fadeTo', targetId: 'head', at: 2.4, duration: 0.4, args: { opacity: 1 } });
        expect(await holds()).toEqual([]);
    });

    it('warns on a render that never draws, and only then', async () => {
        const dir = path.join(root, 'lint-render');
        await run(['init', dir, '--name', 'Render']);
        const component = (key: string, render: string[]) => [
            'import { component2d, Graphics2D, Paint } from "@motionscript/sdk/v1";',
            'export default component2d({',
            `    key: "${key}",`,
            '    state: { ...Paint.state },',
            ...render,
            '});',
        ].join('\n');
        writeFiles(path.join(dir, 'components'), {
            'returned/node.tsx': component('returned', ['    render: (ctx) => {', '        return new Graphics2D().rect({ width: 10, height: 10 });', '    },']),
            'drawn/node.tsx': component('drawn', ['    render(ctx) {', '        ctx.draw(new Graphics2D().rect({ width: 10, height: 10 }));', '    },']),
            'painted/node.tsx': component('painted', ['    render: (c, state) => Paint.draw(c, state, new Graphics2D().circle({ radius: 5 })),']),
            'helper/node.tsx': ['import { component2d, Graphics2D } from "@motionscript/sdk/v1";', 'import { badge } from "./badge";', 'export default component2d({ key: "helper", render: (ctx) => badge(ctx) });'].join('\n'),
            'helper/badge.ts': 'import { Graphics2D } from "@motionscript/sdk/v1";\nexport const badge = (ctx: { draw(g: Graphics2D): void }) => ctx.draw(new Graphics2D().rect({ width: 4, height: 4 }));\n',
        });
        const checked = await run(['check', '--cwd', dir, '--no-layout']);
        const silent = issuesOf(checked).filter((i) => /never draws/.test(i.message));
        expect(silent).toEqual([expect.objectContaining({ severity: 'warning', path: 'components/returned/node.tsx:5', fix: expect.stringMatching(/ctx\.draw/) })]);
    });

    it('renders stills of the first and last frames', async (context) => {
        if (!canRender) context.skip();
        const stills = await run(['still', '--at', 'first,last', '--scale', '0.25', '--cwd', path.join(root, 'demo'), ...(process.platform !== 'darwin' ? ['--software'] : [])]);
        expect(stills.code).toBe(0);
        const files = (stills.json as { stills: Array<{ file: string }> }).stills.map((s) => s.file);
        expect(files).toHaveLength(2);
        for (const file of files) expect(fs.readFileSync(file).subarray(1, 4).toString()).toBe('PNG');
    });
});

describe('where things land', () => {
    let dir: string;
    const text = (id: string, layerOrder: number, props: object) => ({ id, type: 'text', parentId: null, layerOrder, props: { fill: '#ffffff', fontSize: 80, ...props } });

    beforeAll(async () => {
        dir = path.join(root, 'layout');
        expect((await run(['init', dir, '--name', 'Layout'])).code).toBe(0);
    });

    it('finds nothing wrong with the layout of a fresh project', async (context) => {
        if (!canRender) context.skip();
        const checked = await run(['check', '--cwd', dir, ...SOFTWARE]);
        expect(checked.json).toMatchObject({ ok: true, errors: 0, warnings: 0 });
    });

    it('a deliberately overlapping title triggers the layout lint', async (context) => {
        if (!canRender) context.skip();
        const file = withNodes(dir, 'overlap.json', [text('subtitle', 2, { text: 'Layout again' })], [
            { id: 'subtitle-in', type: 'fadeTo', targetId: 'subtitle', at: 0.5, duration: 1, args: { opacity: 1 } },
        ]);
        const checked = await run(['check', file, '--cwd', dir, ...SOFTWARE]);
        expect(checked.json).toMatchObject({ ok: true, errors: 0 });
        const overlap = issuesOf(checked).find((i) => /on top of/.test(i.message));
        expect(overlap).toMatchObject({ severity: 'warning', path: 'tracks[0].clip.nodes[2]', fix: expect.stringMatching(/Move one/) });
        expect(overlap?.message).toMatch(/At 1\.50s \(frame 45\).*the text title/);

        const skipped = await run(['check', file, '--no-layout', '--cwd', dir, ...SOFTWARE]);
        expect(issuesOf(skipped)).toEqual([]);
    });

    it('warns on a node off the frame, text outside the safe area, and text spilling out of its box', async (context) => {
        if (!canRender) context.skip();
        const file = withNodes(dir, 'edges.json', [
            { id: 'bar', type: 'rect', parentId: null, layerOrder: 2, props: { x: 900, y: 0, width: 400, height: 200, fill: '#ff0000' } },
            text('corner', 3, { text: 'Corner', fontSize: 40, x: -880, y: 500 }),
            text('squeezed', 4, { text: 'A much longer headline', width: 200, fontSize: 60, y: -300 }),
        ]);
        const issues = issuesOf(await run(['check', file, '--cwd', dir, ...SOFTWARE]));
        expect(issues.find((i) => /cut off/.test(i.message))).toMatchObject({ severity: 'warning', path: 'tracks[0].clip.nodes[2]' });
        expect(issues.find((i) => /title-safe/.test(i.message))).toMatchObject({ severity: 'warning', path: 'tracks[0].clip.nodes[3]' });
        expect(issues.find((i) => /spills out/.test(i.message))).toMatchObject({ severity: 'warning', path: 'tracks[0].clip.nodes[4]' });
        expect(issues.filter((i) => i.path === 'tracks[0].clip.nodes[1]')).toEqual([]);
    });

    it('draws a filmstrip of the timeline and maps every cell to its frame and why it is there', async (context) => {
        if (!canRender) context.skip();
        const out = path.join(dir, 'out', 'strip');
        const strip = await run(['filmstrip', '--cwd', dir, '--out', out, '--every', '1', '--cols', '3', ...SOFTWARE]);
        expect(strip.code).toBe(0);
        const sheets = (strip.json as { sheets: Array<{ file: string; cells: Array<{ frame: number; time: number; track: string; reason: string; x: number; y: number; w: number; h: number }> }> }).sheets;
        expect(sheets).toHaveLength(1);
        const { file, cells } = sheets[0];
        expect(path.dirname(file)).toBe(out);
        // A 5 s scene at 30 fps: every second, the track's ends, and the title's fade settling at 1.5 s.
        expect(cells.map((c) => c.frame)).toEqual([0, 30, 45, 60, 90, 120, 149]);
        expect(cells[0]).toMatchObject({ time: 0, track: 'scene-1', reason: 'every 1s; track scene-1 starts', w: 384, h: 216 });
        expect(cells[2]).toMatchObject({ time: 1.5, reason: 'tracks[0].clip.commands[0] settles' });
        expect(cells[6].reason).toBe('track scene-1 ends');
        // Three to a row: the fifth sits under the second, below its label.
        expect(cells[4].x).toBe(cells[1].x);
        expect(cells[4].y).toBe(cells[3].y);
        expect(cells[4].y).toBeGreaterThan(cells[1].y + cells[1].h + 10);
        // The title has faded in by 1.5 s: white at the centre of its cell, the dark ground at frame 0.
        const centre = (c: typeof cells[number]) => pixelOf(file, Math.round(c.x + c.w / 2), Math.round(c.y + c.h / 2));
        expect(centre(cells[0])[0]).toBeLessThan(60);
        expect(Math.max(...[cells[2], cells[3]].map((c) => {
            let brightest = 0;
            for (let dx = -40; dx <= 40; dx += 2) brightest = Math.max(brightest, pixelOf(file, Math.round(c.x + c.w / 2 + dx), Math.round(c.y + c.h / 2))[0]);
            return brightest;
        }))).toBeGreaterThan(200);
    });
});

describe('themes', () => {
    type Started = { theme: { id: string; revision: number; fallbacks: Array<{ family: string; used: string }> }; files: string[] };

    it('starts a solid component that wears the theme, and warns about one its finish cannot reach', async () => {
        const dir = path.join(root, 'worn-parts');
        expect((await run(['init', dir, '--name', 'Worn', '--theme', 'engraving', '--no-install'])).code).toBe(0);
        expect((await run(['init', dir, '--component', 'Lid box', '--3d'])).json).toMatchObject({ component: { slug: 'lid-box', key: 'lidBox' } });
        writeFiles(path.join(dir, 'components', 'plain-box'), {
            'node.tsx': [
                'import { component3d, Box3D, Types } from "@motionscript/sdk/v1";',
                'export default component3d({ key: "plainBox", state: { fill: Types.fill("primary") }, children: (state) => [Box3D({ fill: () => state.fill })] });',
            ].join('\n'),
        });
        const doc = withNodes(dir, 'worn.json', [
            { id: 'set', type: 'canvas3d', parentId: null, layerOrder: 3, props: { variant: 'stage', width: 900, height: 700 } },
            { id: 'lid', type: 'lidBox', parentId: 'set', layerOrder: 0, props: { variant: 'solid' } },
            { id: 'plain', type: 'plainBox', parentId: 'set', layerOrder: 1, props: { variant: 'solid' } },
        ]);
        const { issues } = (await run(['check', doc, '--no-layout', '--cwd', dir])).json as { issues: Array<{ message: string; severity: string }> };
        expect(issues.filter((i) => i.severity === 'error')).toEqual([]);
        expect(issues.filter((i) => i.message.includes('is drawn flat')).map((i) => i.message)).toEqual([expect.stringContaining('"plainBox"')]);
    });

    it('lists the built-in themes with their pictures, filtered by a tag', async () => {
        type Listed = { themes: Array<{ id: string; colors: Record<string, string>; finishes: string[]; sheet: string }> };
        const all = (await run(['themes'])).json as Listed;
        expect(all.themes.map((t) => t.id)).toEqual(['printed-atlas', 'drafting-table', 'chalkboard', 'engraving', 'woodblock', 'field-notebook', 'darkroom', 'home-screen', 'signal', 'airbrush', 'mercado', 'soft-goods', 'desktop-95', 'pocket-screen', 'realism']);
        for (const theme of all.themes) expect(fs.existsSync(theme.sheet), theme.id).toBe(true);
        const finance = (await run(['themes', '--tag', 'finance'])).json as Listed;
        expect(finance.themes.map((t) => t.id)).toContain('engraving');
        expect(finance.themes.map((t) => t.id)).not.toContain('chalkboard');
        expect((await run(['themes', 'nope'])).json).toMatchObject({ error: { code: 'UNKNOWN_THEME' } });
        expect((await run(['styles'])).json).toMatchObject({ error: { code: expect.any(String) } });
    });

    it('gives one theme as its guide and names, one of its scenes, or the file whole', async () => {
        const one = (await run(['themes', 'engraving'])).json as { guide: string; styles: Array<{ id: string; for: string[] }>; plates: Array<{ id: string; document: string; picture: string }>; finishes: object[] };
        expect(one.guide).toMatch(/banknote/);
        expect(one.styles.find((s) => s.id === 'solid')!.for).toContain('sphere3d');
        expect(JSON.stringify(one)).not.toContain('fn finish');
        expect(one.plates.map((p) => p.id)).toEqual(['object', 'place', 'data', 'diagram', 'motion']);
        for (const plate of one.plates) expect(fs.existsSync(plate.document) && fs.existsSync(plate.picture), plate.id).toBe(true);

        const plate = (await run(['themes', 'engraving', '--plate', 'data'])).json as { document: { kind: string; themeSource: object; theme?: unknown } };
        expect(plate.document).toMatchObject({ kind: 'project', themeSource: { id: 'engraving', revision: 1 } });
        expect(plate.document.theme).toBeUndefined();
        expect((await run(['themes', 'engraving', '--plate', 'nope'])).json).toMatchObject({ error: { code: 'INVALID_OPTION' } });

        const whole = (await run(['themes', 'engraving', '--all'])).json as { finishes: Array<{ source: string }> };
        expect(whole.finishes[0].source).toContain('fn finish');
    });

    it('starts three projects in three different themes when asked for auto three times', async () => {
        fs.rmSync(path.join(home, 'themes-recent.json'), { force: true });
        const ids: string[] = [];
        for (const n of [1, 2, 3]) {
            const dir = path.join(root, `auto-${n}`);
            const made = await run(['init', dir, '--theme', 'auto', '--no-install']);
            expect(made.code).toBe(0);
            const { theme, files } = made.json as Started;
            ids.push(theme.id);
            expect(files).toContain('THEME.md');
            expect(fs.readFileSync(path.join(dir, 'THEME.md'), 'utf8')).toMatch(new RegExp(`Theme \`${theme.id}\`, revision 1[.,]`));
            // Offline (--no-install), every family is set in a bundled face, so nothing falls back at render time.
            const doc = JSON.parse(fs.readFileSync(path.join(dir, 'video.json'), 'utf8'));
            expect(doc.themeSource).toMatchObject({ id: theme.id, revision: 1 });
            for (const preset of Object.values(doc.theme.typography) as Array<{ fontFamily: string }>) expect(['Inter', 'JetBrains Mono']).toContain(preset.fontFamily);
            const checked = await run(['check', '--cwd', dir, '--no-layout', ...SOFTWARE]);
            expect(checked.json).toMatchObject({ ok: true, errors: 0, warnings: 0 });
            // Its sheet and plates come with it.
            expect(files).toEqual(expect.arrayContaining([path.join('themes', theme.id, 'sheet.jpg'), path.join('themes', theme.id, 'data.json')]));
            // A plate checks in the project though it only names its theme, and one drawn with a kit's part says which.
            expect((await run(['check', path.join('themes', theme.id, 'diagram.json'), '--cwd', dir, '--no-layout', ...SOFTWARE])).json).toMatchObject({ ok: true, errors: 0, warnings: 0 });
            expect(fs.readFileSync(path.join(dir, 'THEME.md'), 'utf8')).toContain('- `data`: `motionscript add charts/barChart`');
        }
        expect(new Set(ids).size).toBe(3);
        const recent = JSON.parse(fs.readFileSync(path.join(home, 'themes-recent.json'), 'utf8')) as { picks: Array<{ id: string }> };
        expect(recent.picks.slice(0, 3).map((p) => p.id)).toEqual([...ids].reverse());
    });

    it('starts a project in a theme file, keeps it in themes/, and checks it', async () => {
        const dir = path.join(root, 'own-theme');
        const source = path.join(root, 'ours.theme.json');
        const theme = {
            format: 1, id: 'ours', name: 'Ours', revision: 4, extends: 'engraving',
            colors: [{ id: 'background', name: 'Background', value: '#101010' }],
            text: [],
        };
        fs.writeFileSync(source, JSON.stringify(theme));
        const made = await run(['init', dir, '--theme', source, '--no-install']);
        expect(made.code).toBe(0);
        const doc = JSON.parse(fs.readFileSync(path.join(dir, 'video.json'), 'utf8'));
        expect(doc.themeSource).toEqual({ id: 'ours', revision: 4 });
        expect(doc.theme.colors).toMatchObject({ background: '#101010', accent: '#B4472A' });
        expect(JSON.parse(fs.readFileSync(path.join(dir, 'themes', 'ours.theme.json'), 'utf8'))).toEqual(theme);
        expect(fs.readFileSync(path.join(dir, 'THEME.md'), 'utf8')).toContain('Theme `ours`, revision 4.');
        expect((await run(['check', '--cwd', dir, '--no-layout', ...SOFTWARE])).json).toMatchObject({ ok: true, warnings: 0 });

        // The theme file moves on and breaks: check says so, as warnings, and still renders.
        fs.writeFileSync(path.join(dir, 'themes', 'ours.theme.json'), JSON.stringify({ ...theme, revision: 5, colors: [{ id: 'background', name: 'Background', value: '{nowhere}' }] }));
        const issues = issuesOf(await run(['check', '--cwd', dir, '--no-layout', ...SOFTWARE]));
        expect(issues).toEqual([
            expect.objectContaining({ severity: 'warning', path: 'themes/ours.theme.json#colors[0].value', message: expect.stringMatching(/"\{nowhere\}", which is no colour/) }),
            expect.objectContaining({ severity: 'warning', path: 'themeSource.revision', message: expect.stringMatching(/revision 5; this document was compiled from revision 4/) }),
        ]);
        expect((await run(['init', path.join(root, 'bad'), '--theme', 'ours', '--no-install'])).json).toMatchObject({ error: { code: 'UNKNOWN_THEME' } });
    });

    it('warns on a colour written by value in a themed document', async () => {
        const dir = path.join(root, 'auto-1');
        const file = withNodes(dir, 'literal.json', [{ id: 'bar', type: 'rect', parentId: null, layerOrder: 2, props: { width: 100, height: 100, fill: '#ff0000' } }]);
        const issues = issuesOf(await run(['check', file, '--cwd', dir, '--no-layout', ...SOFTWARE]));
        expect(issues).toEqual(expect.arrayContaining([expect.objectContaining({ severity: 'warning', path: 'tracks[0].clip.nodes[2].props.fill', message: expect.stringMatching(/#ff0000/) })]));
    });

    it('shows a colour\'s alias in THEME.md, and reads a finish kept in a file beside the theme', async () => {
        const src = path.join(root, 'aliased');
        writeFiles(src, {
            'finishes/flat.wgsl': 'fn finish(f: Finish) -> vec4f { return vec4f(f.color, 1.0); }\n',
            'aliased.theme.json': JSON.stringify({
                format: 1, id: 'aliased', name: 'Aliased', extends: 'engraving', text: [],
                colors: [{ id: 'grey-50', name: 'Grey 50', value: '#F7F7F5', group: 'Base' }, { id: 'background', name: 'Background', value: '{grey-50}' }],
                finishes: [{ id: 'flat', name: 'Flat', file: 'finishes/flat.wgsl' }],
            }),
        });
        const dir = path.join(root, 'aliased-project');
        expect((await run(['init', dir, '--theme', path.join(src, 'aliased.theme.json'), '--no-install'])).code).toBe(0);
        const doc = JSON.parse(fs.readFileSync(path.join(dir, 'video.json'), 'utf8'));
        expect(doc.theme.colors.background).toBe('#F7F7F5');
        expect(doc.theme.finishes.flat.source).toContain('fn finish');
        expect(doc.theme.styles.shape).toBeDefined();
        const md = fs.readFileSync(path.join(dir, 'THEME.md'), 'utf8');
        expect(md).toContain('| `background` | {grey-50} = #F7F7F5 |');
        expect(md).toContain('## Rules');
        expect((await run(['check', '--cwd', dir, '--no-layout', ...SOFTWARE])).json).toMatchObject({ ok: true, warnings: 0 });

        fs.rmSync(path.join(src, 'finishes'), { recursive: true });
        expect((await run(['init', path.join(root, 'no-finish'), '--theme', path.join(src, 'aliased.theme.json'), '--no-install'])).json).toMatchObject({ error: { code: 'INVALID_THEME', message: expect.stringMatching(/finishes\/flat\.wgsl/) } });
    });

    it('warns on a shape with no style, on a look set over one, and not on a full-frame ground', async () => {
        const dir = path.join(root, 'styled');
        expect((await run(['init', dir, '--theme', 'engraving', '--no-install'])).code).toBe(0);
        const file = withNodes(dir, 'styled.json', [
            { id: 'ground', type: 'rect', parentId: null, layerOrder: 2, props: { width: 1920, height: 1080, fill: 'surface' } },
            { id: 'bare', type: 'rect', parentId: null, layerOrder: 3, props: { width: 100, height: 100, fill: 'primary' } },
            { id: 'round', type: 'rect', parentId: null, layerOrder: 4, props: { variant: 'shape', width: 100, height: 100, cornerRadius: 30, stroke: { weight: 17, fill: 'ink' } } },
            { id: 'good', type: 'ellipse', parentId: null, layerOrder: 5, props: { variant: 'highlight', width: 100, height: 100 } },
            { id: 'none', type: 'rect', parentId: null, layerOrder: 6, props: { variant: null, width: 100, height: 100, fill: 'primary' } },
        ]);
        const issues = issuesOf(await run(['check', file, '--cwd', dir, '--no-layout', ...SOFTWARE]));
        expect(issues.map((i) => i.path).sort()).toEqual([
            'tracks[0].clip.nodes[3].props.variant',
            'tracks[0].clip.nodes[4].props.cornerRadius',
            'tracks[0].clip.nodes[4].props.stroke',
        ]);
        expect(issues.find((i) => i.path.endsWith('variant'))).toMatchObject({ fix: 'Set "variant": "shape".' });
    });

    it('draws a theme\'s picture sheet, beside a theme of the project\'s own with a picture of each plate', async (context) => {
        if (!canRender) context.skip();
        const dir = path.join(root, 'sheeted');
        writeFiles(dir, {
            'public/.keep': '',
            'themes/mine.theme.json': JSON.stringify({ format: 1, id: 'mine', name: 'Mine', extends: 'engraving', colors: [], text: [], plates: [{ id: 'scene', name: 'Scene' }] }),
            'themes/mine/scene.json': JSON.stringify({
                kind: 'project', formatVersion: 1, name: 'Scene', fps: 30, viewport: { width: 1920, height: 1080 }, themeSource: { id: 'mine' },
                tracks: [{ id: 's', duration: 1, clip: { kind: 'still', nodes: [{ id: '', type: 'canvas2d', parentId: null, layerOrder: 0, props: { fill: 'accent' } }] } }],
            }),
        });
        const drawn = await run(['themes', 'sheet', 'mine', '--cwd', dir, '--no-install', ...SOFTWARE]);
        expect(drawn.code).toBe(0);
        const { sheet, pictures, scenes } = drawn.json as { sheet: string; pictures: string[]; scenes: string[] };
        expect(scenes).toEqual(['names', 'scene']);
        expect(path.relative(dir, sheet)).toBe(path.join('themes', 'mine', 'sheet.png'));
        expect(pictures.map((f) => path.relative(dir, f))).toEqual([path.join('themes', 'mine', 'scene.jpg')]);
        // The second cell is the plate: the theme's accent, #B4472A.
        const [r, g, b] = pixelOf(sheet, 8 + 640 + 8 + 100, 100);
        expect([Math.abs(r - 0xb4), Math.abs(g - 0x47), Math.abs(b - 0x2a)].every((d) => d <= 2)).toBe(true);
    });

    it('copies a theme\'s file assets into public/, lists them in THEME.md, and warns when one goes missing', async () => {
        const src = path.join(root, 'kit-theme');
        writeFiles(src, {
            'assets/logo.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>',
            'kit.theme.json': JSON.stringify({
                format: 1, id: 'kit', name: 'Kit', revision: 2, extends: 'engraving',
                colors: [], text: [],
                assets: [
                    { id: 'logo', name: 'Logo', kind: 'image', src: 'assets/logo.svg', usage: 'Top left on the end card.' },
                    { id: 'sting', name: 'Sting', kind: 'audio', src: 'assets/sting.wav' },
                ],
                roles: { logo: 'logo' },
            }),
        });
        const dir = path.join(root, 'kit-project');
        const made = await run(['init', dir, '--theme', path.join(src, 'kit.theme.json'), '--no-install']);
        expect(made.code).toBe(0);
        expect(made.err).toMatch(/asset sting names assets\/sting\.wav, which is not beside the theme file/);
        expect((made.json as { files: string[] }).files).toEqual(expect.arrayContaining([path.join('public', 'themes', 'kit', 'assets', 'logo.svg')]));
        expect(fs.existsSync(path.join(dir, 'public', 'themes', 'kit', 'assets', 'logo.svg'))).toBe(true);
        const md = fs.readFileSync(path.join(dir, 'THEME.md'), 'utf8');
        expect(md).toContain('| `logo` | image | logo | `themes/kit/assets/logo.svg` | Top left on the end card. |');

        fs.rmSync(path.join(dir, 'public', 'themes', 'kit', 'assets', 'logo.svg'));
        const issues = issuesOf(await run(['check', '--cwd', dir, '--no-layout', ...SOFTWARE]));
        expect(issues).toEqual([
            expect.objectContaining({ severity: 'warning', path: 'theme:kit#assets.logo', message: 'The theme\'s image "logo" is not in the project: public/themes/kit/assets/logo.svg is missing.' }),
            expect.objectContaining({ severity: 'warning', path: 'theme:kit#assets.sting', fix: 'Copy assets/sting.wav from beside the theme file to public/themes/kit/assets/sting.wav.' }),
        ]);
    });

    it('warns on the theme\'s rules, each with a fix, without refusing to render', async (context) => {
        const dir = path.join(root, 'ruled');
        const source = path.join(root, 'ruled.theme.json');
        const base = (await run(['themes', 'engraving', '--all'])).json;
        fs.writeFileSync(path.join(root, 'ruleless.theme.json'), JSON.stringify({ ...base, id: 'ruleless', rules: [] }));
        fs.writeFileSync(source, JSON.stringify({
            format: 1, id: 'ruled', name: 'Ruled', extends: 'ruleless', colors: [], text: [],
            rules: [
                { kind: 'onlyFonts' }, { kind: 'noRawColors', tolerance: 0.03 }, { kind: 'textLength', style: 'title', maxWords: 3 },
                { kind: 'maxPerFrame', color: 'accent', max: 1 }, { kind: 'safeArea', inset: 0.05 }, { kind: 'contrast', text: ['body'], min: 4.5 },
                { kind: 'sparkle' },
            ],
        }));
        expect((await run(['init', dir, '--theme', source, '--name', 'One two three four', '--no-install'])).code).toBe(0);
        const file = withNodes(dir, 'ruled.json', [
            { id: 'odd', type: 'text', parentId: null, layerOrder: 2, props: { text: 'Hello', fontFamily: 'Comic Sans MS', y: -200 } },
            { id: 'dot-a', type: 'rect', parentId: null, layerOrder: 3, props: { variant: null, x: -300, width: 80, height: 80, fill: 'accent' } },
            { id: 'dot-b', type: 'rect', parentId: null, layerOrder: 4, props: { variant: null, x: 300, width: 80, height: 80, fill: '#B5482B' } },
            { id: 'card', type: 'rect', parentId: null, layerOrder: 5, props: { variant: null, y: -300, width: 900, height: 160, fill: 'primary' } },
            { id: 'on-card', type: 'text', parentId: null, layerOrder: 6, props: { text: 'Low contrast', variant: 'body', y: -300 } },
            { id: 'dot-c', type: 'rect', parentId: null, layerOrder: 7, props: { variant: null, x: 600, y: 200, width: 80, height: 80, fill: 'accent' } },
        ]);
        const static_ = issuesOf(await run(['check', file, '--cwd', dir, '--no-layout', ...SOFTWARE]));
        expect(static_).toEqual([
            expect.objectContaining({ severity: 'warning', path: 'tracks[0].clip.nodes[2].props.fontFamily', message: expect.stringMatching(/"Comic Sans MS" is not declared/) }),
            expect.objectContaining({ severity: 'warning', path: 'themes/ruled.theme.json#rules[6]', message: expect.stringMatching(/"sparkle" is not a rule kind/) }),
            expect.objectContaining({ severity: 'warning', path: 'tracks[0].clip.nodes[2].props.fontFamily', message: expect.stringMatching(/^Theme rule onlyFonts: The text odd "Hello" is set in "Comic Sans MS"/) }),
            expect.objectContaining({ severity: 'warning', path: 'tracks[0].clip.nodes[4].props.fill', message: expect.stringMatching(/^Theme rule noRawColors:/), fix: 'Use "accent", the theme colour it matches.' }),
            expect.objectContaining({ severity: 'warning', path: 'tracks[0].clip.nodes[1].props.text', message: expect.stringMatching(/^Theme rule textLength: The text title "One two three four" has 4 words/) }),
        ]);
        if (!canRender) context.skip();
        const checked = await run(['check', file, '--cwd', dir, ...SOFTWARE]);
        expect(checked.json).toMatchObject({ ok: true, errors: 0 });
        const rules = issuesOf(checked).filter((i) => i.message.startsWith('Theme rule'));
        expect(rules.find((i) => /maxPerFrame/.test(i.message))).toMatchObject({ path: 'tracks[0].clip.nodes[7]', message: expect.stringMatching(/2 nodes paint with "accent"/) });
        expect(rules.find((i) => /contrast/.test(i.message))).toMatchObject({ path: 'tracks[0].clip.nodes[6]', fix: expect.stringMatching(/^Set it in "/) });
    });

    it('exports a theme to DTCG, Figma variables, a design-system tokens.json, a sheet and frame.md, and imports them back', async () => {
        const dir = path.join(root, 'interchange');
        fs.mkdirSync(dir, { recursive: true });
        const exported: Record<string, string> = {};
        for (const to of ['dtcg', 'figma', 'design-system', 'sheet', 'frame']) {
            const out = await run(['themes', 'export', 'engraving', '--to', to, '--cwd', dir]);
            expect(out.code).toBe(0);
            exported[to] = (out.json as { file: string }).file;
        }
        expect(Object.values(exported).map((f) => path.basename(f))).toEqual(['engraving.dtcg.json', 'engraving.figma-variables.json', 'engraving.tokens.json', 'engraving.sheet.html', 'frame.md']);
        expect(fs.readFileSync(exported.sheet, 'utf8')).toContain('fonts.googleapis.com/css2?family=Bodoni+Moda');
        expect((await run(['themes', 'export', 'engraving', '--to', 'dtcg', '--cwd', dir])).json).toMatchObject({ error: { code: 'ALREADY_EXISTS' } });
        const printed = await run(['themes', 'export', 'engraving', '--to', 'dtcg', '--out', '-', '--cwd', dir]);
        expect(JSON.parse((printed.json as { content: string }).content).color.background.$value).toMatchObject({ colorSpace: 'srgb' });
        expect((await run(['themes', 'export', 'engraving', '--to', 'pdf', '--cwd', dir])).json).toMatchObject({ error: { code: 'INVALID_OPTION' } });

        const engraving = (await run(['themes', 'engraving', '--all'])).json as { colors: Array<{ id: string; value: unknown }> };
        for (const [from, file] of [['dtcg', exported.dtcg], ['figma', exported.figma], ['design-system', exported['design-system']]]) {
            const imported = await run(['themes', 'import', file, '--out', path.join(dir, `back-${from}.theme.json`), '--cwd', dir]);
            expect(imported.json).toMatchObject({ from, id: 'engraving', issues: [] });
            const back = JSON.parse(fs.readFileSync(path.join(dir, `back-${from}.theme.json`), 'utf8')) as { colors: Array<{ id: string; value: unknown }> };
            expect(back.colors.find((c) => c.id === 'accent')!.value).toMatch(/^#B4472A$/i);
            expect(back.colors.map((c) => c.id)).toEqual(engraving.colors.map((c) => c.id));
        }
        const started = await run(['init', path.join(dir, 'from-dtcg'), '--theme', path.join(dir, 'back-dtcg.theme.json'), '--no-install']);
        expect(started.code).toBe(0);
        expect((await run(['themes', 'import', path.join(dir, 'back-dtcg.theme.json'), '--cwd', dir])).json).toMatchObject({ error: { code: 'INVALID_OPTION', message: expect.stringMatching(/already a theme/) } });
    });

    it('renders the same frame under each theme, to pick one', async (context) => {
        if (!canRender) context.skip();
        const dir = path.join(root, 'auto-2');
        const framed = await run(['still', '--cwd', dir, '--theme', 'chalkboard,engraving', '--at', 'last', '--scale', '0.25', '--no-install', ...SOFTWARE]);
        expect(framed.code).toBe(0);
        const themes = (framed.json as { themes: Array<{ id: string; stills: Array<{ file: string }> }> }).themes;
        expect(themes.map((t) => t.id)).toEqual(['chalkboard', 'engraving']);
        const [chalk, plate] = themes.map((t) => t.stills[0].file);
        expect(path.relative(dir, chalk)).toBe(path.join('out', 'theme-frames', 'chalkboard.png'));
        // Each frame's ground is its theme's background colour.
        expect(pixelOf(chalk, 4, 4).slice(0, 3)).toEqual([0x26, 0x42, 0x38]);
        expect(pixelOf(plate, 4, 4).slice(0, 3)).toEqual([0xef, 0xf1, 0xe4]);
    });

    it('sets a theme frame in the theme\'s own family from the machine\'s font cache, not in a fallback', async (context) => {
        if (!canRender) context.skip();
        const dir = path.join(root, 'auto-3');
        // A face cached as EB Garamond (field-notebook's only family): JetBrains Mono's outlines, so it cannot pass for the fallback.
        const cache = path.join(home, 'fonts', 'eb-garamond');
        fs.mkdirSync(cache, { recursive: true });
        fs.copyFileSync(path.join(FONTS_DIR, 'jetbrains-mono', 'jetbrains-mono-400.ttf'), path.join(cache, 'EB Garamond-400.ttf'));
        const frame = async () => {
            const framed = await run(['still', '--cwd', dir, '--theme', 'field-notebook', '--at', 'last', '--scale', '0.25', '--no-install', ...SOFTWARE]);
            expect(framed.code).toBe(0);
            const [theme] = (framed.json as { themes: Array<{ fallbacks: unknown[]; stills: Array<{ file: string }> }>; messages: Array<{ text: string }> }).themes;
            return { fallbacks: theme.fallbacks, bytes: fs.readFileSync(theme.stills[0].file), messages: (framed.json as { messages: Array<{ text: string }> }).messages };
        };
        try {
            const cached = await frame();
            expect(cached.fallbacks).toEqual([]);
            expect(cached.messages.filter((m) => /EB Garamond/.test(m.text))).toEqual([]);
            expect(fs.existsSync(path.join(dir, 'public', 'fonts'))).toBe(false);

            fs.rmSync(cache, { recursive: true, force: true });
            const fallen = await frame();
            expect(fallen.fallbacks).toEqual([{ family: 'EB Garamond', used: 'Inter' }]);
            expect(fallen.bytes.equals(cached.bytes)).toBe(false);
        } finally {
            fs.rmSync(path.join(home, 'fonts'), { recursive: true, force: true });
        }
    });
});
