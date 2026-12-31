import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ownDataFile, projectData } from '../project-data.js';

const folder = (files: Record<string, string> = {}): string => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-data-'));
    for (const [name, text] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
        fs.writeFileSync(path.join(dir, name), text);
    }
    return dir;
};
const URL_OF = () => 'https://files.example.com/geo/v1/{id}.json';

beforeEach(() => vi.stubEnv('MOTIONSCRIPT_HOME', folder()));
afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
});

describe('a project\'s data', () => {
    it('is its own file first, in any case and any form', async () => {
        const dir = folder({ 'data/biology/structures/my-enzyme.pdb': 'ATOM', 'data/geography/regions/countries/FR.json': '{}' });
        expect(ownDataFile(dir, 'biology/structures', 'MY-ENZYME')).toMatch(/my-enzyme\.pdb$/);
        const fetched = vi.fn();
        vi.stubGlobal('fetch', fetched);
        expect(await projectData(dir, URL_OF)('biology/structures/MY-ENZYME')).toBe('ATOM');
        expect(await projectData(dir, URL_OF)('geography/regions/countries/FR')).toBe('{}');
        expect(fetched).not.toHaveBeenCalled();
    });

    it('is downloaded once', async () => {
        const fetched = vi.fn(async (_url: string) => new Response('{"a":1}'));
        vi.stubGlobal('fetch', fetched);
        const read = projectData(folder(), URL_OF);
        expect(await read('geography/regions/countries/DE')).toBe('{"a":1}');
        expect(await read('geography/regions/countries/DE')).toBe('{"a":1}');
        expect(fetched.mock.calls).toEqual([['https://files.example.com/geo/v1/countries/DE.json']]);
    });

    it('says what is not there and what could not be read apart', async () => {
        vi.stubGlobal('fetch', async (url: string) => new Response('', { status: url.includes('ZZ') ? 404 : 500 }));
        const read = projectData(folder(), URL_OF);
        expect(await read('geography/regions/countries/ZZ')).toBeNull();
        await expect(read('geography/regions/countries/FR')).rejects.toThrow('HTTP 500');
    });

    it('reads nothing outside its folder', async () => {
        expect(await projectData(folder(), () => undefined)('geography/regions/../../secret')).toBeNull();
    });
});
