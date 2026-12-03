import fs from 'node:fs';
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

    it('describes a node type with its commands', async () => {
        const rect = await run(['nodes', 'rect']);
        expect(rect.code).toBe(0);
        expect(Object.keys((rect.json as { commands: object }).commands)).toContain('moveTo');
    });

    it('reports the editors it can reach (none here)', async () => {
        expect(await run(['editors'])).toMatchObject({ code: 0, json: { editors: [] } });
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
