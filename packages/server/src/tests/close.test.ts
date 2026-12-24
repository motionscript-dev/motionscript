import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { beforeAll, expect, it } from 'vitest';
import { BOOT_TIMEOUT_MS } from './server.fixtures.js';

const here = path.dirname(fileURLToPath(import.meta.url));
let code: string;

beforeAll(async () => {
    const { outputFiles } = await build({ entryPoints: [path.join(here, 'close.child.ts')], bundle: true, packages: 'external', platform: 'node', format: 'esm', write: false });
    code = outputFiles[0].text;
});

function run(name: string): unknown {
    const { status, signal, stdout, stderr } = spawnSync(process.execPath, ['--input-type=module', '-', name], { input: code, encoding: 'utf8', cwd: path.resolve(here, '../..'), timeout: BOOT_TIMEOUT_MS * 2 });
    expect({ status, signal }, stderr.slice(-2000)).toEqual({ status: 0, signal: null });
    return JSON.parse(stdout);
}

it('may be closed while it draws: what is under way ends with CLOSED, before close() resolves', () => {
    expect(run('drawing')).toEqual(['CLOSED']);
}, BOOT_TIMEOUT_MS * 2);

it('draws the same on a new device while renderers of the one before are alive', () => {
    expect(run('released')).toEqual(Array(8).fill(true));
}, BOOT_TIMEOUT_MS * 2);

it('may be closed from inside a render of its own', () => {
    expect(run('within')).toBe('drew');
}, BOOT_TIMEOUT_MS);
