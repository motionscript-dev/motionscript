import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { probeEnvironment } from '@motionscript/server/doctor';
import { main } from '../cli.js';
import type { Io } from '../output.js';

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
        expect(made.json).toMatchObject({ mode: 'document', size: { width: 1080, height: 1920 } });
        const checked = await run(['check', '--cwd', path.join(root, 'demo')]);
        expect(checked).toMatchObject({ code: 0, json: { ok: true, errors: 0 } });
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

    it('fails check on a 3D stage environment or post pass the renderer does not draw', async () => {
        const doc = {
            formatVersion: 1, kind: 'project', name: 'Stage', fps: 30, viewport: { width: 640, height: 360 },
            tracks: [{ id: 's', duration: 1, clip: { kind: 'composition', commands: [], nodes: [
                { id: '', type: 'canvas2d', parentId: null, layerOrder: 0, props: {} },
                { id: 'stage', type: 'canvas3d', parentId: null, layerOrder: 1, props: { environment: { type: 'hdri' }, post: [{ type: 'bloom', intensity: 2 }, { type: 'vignette' }] } },
            ] } }],
        };
        fs.writeFileSync(path.join(root, 'demo', 'stage.json'), JSON.stringify(doc));
        const checked = await run(['check', 'stage.json', '--cwd', path.join(root, 'demo')]);
        expect(checked.code).toBe(1);
        const paths = (checked.json as { issues: Array<{ path: string }> }).issues.map((i) => i.path);
        expect(paths).toEqual(expect.arrayContaining([
            'tracks[0].clip.nodes[1].props.environment.type',
            'tracks[0].clip.nodes[1].props.post[0].intensity',
            'tracks[0].clip.nodes[1].props.post[1].type',
        ]));
    });

    it('describes a node type with its commands', async () => {
        const rect = await run(['nodes', 'rect']);
        expect(rect.code).toBe(0);
        expect(Object.keys((rect.json as { commands: object }).commands)).toContain('moveTo');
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
            expect(calls.at(-1)?.body).toEqual({ path: doc });

            const link = path.join(cwd, '.motionscript', 'editor.json');
            const links = JSON.parse(fs.readFileSync(link, 'utf8'));
            links.documents['video.json'].projectId = 'gone';
            fs.writeFileSync(link, JSON.stringify(links));
            const relinked = await run(['open', '--cwd', cwd]);
            expect(relinked).toMatchObject({ code: 0, json: { projectId: 'p1' } });
            expect(relinked.err).toMatch(/is gone; importing a new one/);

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

    it('renders stills of the first and last frames', async (context) => {
        if (!canRender) context.skip();
        const stills = await run(['still', '--at', 'first,last', '--scale', '0.25', '--cwd', path.join(root, 'demo'), ...(process.platform !== 'darwin' ? ['--software'] : [])]);
        expect(stills.code).toBe(0);
        const files = (stills.json as { stills: Array<{ file: string }> }).stills.map((s) => s.file);
        expect(files).toHaveLength(2);
        for (const file of files) expect(fs.readFileSync(file).subarray(1, 4).toString()).toBe('PNG');
    });
});
