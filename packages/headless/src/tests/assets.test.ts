import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { assetLoader } from '../node/assets.js';

/** What a document's `src` reads: the file's text and type, or the error's message. */
async function read(load: (src: string) => Promise<Blob>, src: string): Promise<{ text: string; type: string } | { error: string }> {
    try {
        const blob = await load(src);
        return { text: await blob.text(), type: blob.type };
    } catch (error) {
        return { error: (error as Error).message };
    }
}

describe('an asset source', () => {
    let root: string;
    let assets: string;
    let load: (src: string) => Promise<Blob>;

    beforeEach(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-headless-assets-'));
        assets = path.join(root, 'public');
        fs.mkdirSync(path.join(assets, 'img'), { recursive: true });
        fs.writeFileSync(path.join(assets, 'img', 'a.png'), 'inside');
        fs.writeFileSync(path.join(assets, '..dots.txt'), 'dotted name');
        fs.writeFileSync(path.join(assets, 'dup.txt'), 'from assets');
        fs.writeFileSync(path.join(assets, 'clip.WAV'), 'wave');
        fs.writeFileSync(path.join(assets, 'blob.bin'), 'bytes');
        fs.mkdirSync(path.join(root, 'public-secret'));
        fs.writeFileSync(path.join(root, 'public-secret', 'x.txt'), 'secret');
        fs.writeFileSync(path.join(root, 'outside.txt'), 'outside');
        fs.writeFileSync(path.join(root, 'served.txt'), 'from serve');
        load = assetLoader({ assetsDir: assets, serve: { '/dup.txt': path.join(root, 'served.txt'), 'noslash.txt': path.join(root, 'served.txt') } });
    });

    afterEach(() => {
        fs.rmSync(root, { recursive: true, force: true });
    });

    it('reads a relative source, or one from the root, inside the assets directory', async () => {
        expect(await read(load, 'img/a.png')).toEqual({ text: 'inside', type: 'image/png' });
        expect(await read(load, '/img/a.png')).toMatchObject({ text: 'inside' });
        expect(await read(load, './img/a.png')).toMatchObject({ text: 'inside' });
        expect(await read(load, '..dots.txt')).toMatchObject({ text: 'dotted name' });
    });

    it('reads `serve` before the assets directory, by pathname alone, and matches its keys exactly', async () => {
        expect(await read(load, 'dup.txt')).toMatchObject({ text: 'from serve' });
        expect(await read(load, 'dup.txt?v=2')).toMatchObject({ text: 'from serve' });
        expect(await read(load, 'noslash.txt')).toMatchObject({ error: expect.stringContaining('asset not found') });
    });

    it('labels a file by its extension, in any case, and falls back to a binary type', async () => {
        expect(await read(load, 'clip.WAV')).toMatchObject({ type: 'audio/wav' });
        expect(await read(load, 'blob.bin')).toMatchObject({ type: 'application/octet-stream' });
    });

    it('refuses a sibling directory whose name starts with the assets directory\'s, and a traversal above it', async () => {
        for (const src of ['..%2Fpublic-secret%2Fx.txt', '..%2Foutside.txt', 'img%2F..%2F..%2Foutside.txt', encodeURIComponent(path.join(root, 'outside.txt'))]) {
            expect(await read(load, src), src).toMatchObject({ error: expect.stringContaining('asset not found') });
        }
    });

    it('refuses a symlink inside the assets directory that points out of it', async (context) => {
        try {
            fs.symlinkSync(path.join(root, 'public-secret'), path.join(assets, 'linked'), 'dir');
        } catch {
            context.skip();
        }
        expect(await read(load, 'linked/x.txt')).toMatchObject({ error: expect.stringContaining('asset not found') });
    });

    it('refuses a malformed escape, a missing file and a directory', async () => {
        for (const src of ['%E0%A4%A', 'img/missing.png', 'img']) {
            expect(await read(load, src), src).toMatchObject({ error: expect.stringContaining('asset not found') });
        }
    });

    it('reads a data: address as it is', async () => {
        expect(await read(load, 'data:text/plain,hello')).toMatchObject({ text: 'hello' });
    });
});
