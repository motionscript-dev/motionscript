import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { main } from '../cli.js';

/** What `render` asks of the engine, with a stand-in for it: no GPU and no ffmpeg. */

const renderVideoFile = vi.hoisted(() => vi.fn());
const opened = vi.hoisted(() => vi.fn());

vi.mock('../session.js', async (original) => ({
    ...await original<object>(),
    withEngine: (_ctx: unknown, work: (session: unknown) => unknown) => {
        opened();
        return work({ engine: { renderVideoFile }, document: { name: 'Meadow' }, project: { root: dir } });
    },
}));
vi.mock('../commands/check.js', async (original) => ({ ...await original<object>(), checkDocument: async () => ({ ok: true }), formatCheck: () => '', tellLeftOut: async () => undefined }));
vi.mock('../drawn.js', async (original) => ({ ...await original<object>(), drawn: (_ctx: unknown, _session: unknown, outcome: unknown) => outcome }));

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-render-'));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

async function run(...args: string[]): Promise<{ code: number; json: Record<string, unknown> }> {
    let out = '';
    const code = await main(['render', ...args, '--out', path.join(dir, 'out.mp4'), '--json'], { out: (t) => (out += t), err: () => undefined });
    return { code, json: JSON.parse(out) as Record<string, unknown> };
}
const asked = () => renderVideoFile.mock.calls[0][1] as Record<string, unknown>;

describe('motionscript render --bitrate', () => {
    beforeEach(() => {
        opened.mockClear();
        renderVideoFile.mockReset().mockImplementation(async (file: string) => fs.writeFileSync(file, ''));
    });

    it.each([['70M', 70_000_000], ['800k', 800_000], ['12000000', 12_000_000]])('reads %s as bits a second', async (value, bits) => {
        expect((await run('--bitrate', value)).code).toBe(0);
        expect(asked().bitrate).toBe(bits);
    });

    it('leaves the rate to the engine when it is not given', async () => {
        await run();
        expect(asked().bitrate).toBeUndefined();
        expect(asked().quality).toBeUndefined();
        renderVideoFile.mockClear();
        await run('--quality', 'standard');
        expect(asked()).toMatchObject({ quality: 'standard', bitrate: undefined });
    });

    it.each(['fast', '0', '-5M', '', '70'])('refuses %j before anything is opened', async (value) => {
        const { code, json } = await run('--bitrate', value);
        expect(code).not.toBe(0);
        expect(json).toMatchObject({ error: { code: 'INVALID_OPTION' } });
        expect(opened).not.toHaveBeenCalled();
    });
});
