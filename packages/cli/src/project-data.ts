import fs from 'node:fs';
import path from 'node:path';

import { motionscriptHome } from './paths.js';

// Where a kit's hosted data comes from for a command: the project's `public/data/` first, in any form the kit reads
// (`public/data/biology/structures/my-enzyme.pdb` is the structure `SPIKE`), then a copy of what was downloaded before, then
// the collection's own address. A published file never changes, so a copy is good for ever and a second render needs no
// network.

const COLLECTION = /^([a-z0-9-]+\/[A-Za-z0-9-]+)\/(.+)$/;

function split(at: string): { key: string; id: string } | null {
    const match = COLLECTION.exec(at);
    return match && /^[\w-]+(\/[\w-]+)*$/.test(match[2]) ? { key: match[1], id: match[2] } : null;
}

/** The project's own file for an item: named as it is, in any case, with any ending. */
export function ownDataFile(publicDir: string, key: string, id: string): string | null {
    const wanted = path.join(publicDir, 'data', key, id);
    let files: string[];
    try {
        files = fs.readdirSync(path.dirname(wanted));
    } catch {
        return null;
    }
    const name = path.basename(wanted).toLowerCase();
    const file = files.find((each) => path.parse(each).name.toLowerCase() === name && path.extname(each) !== '');
    return file === undefined ? null : path.join(path.dirname(wanted), file);
}

function cached(url: string): string {
    const { host, pathname } = new URL(url);
    return path.join(motionscriptHome(), 'cache', 'data', host.replace(/[^\w.-]/g, '_'), ...pathname.split('/').filter(Boolean));
}

async function hosted(url: string): Promise<string | null> {
    const file = cached(url);
    try {
        return await fs.promises.readFile(file, 'utf8');
    } catch {
        // Not downloaded yet.
    }
    const response = await fetch(url);
    // Some object stores answer a missing key with 400, not 404.
    if (response.status === 404 || response.status === 400) return null;
    if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
    const text = await response.text();
    try {
        const part = `${file}.${process.pid}.part`;
        await fs.promises.mkdir(path.dirname(file), { recursive: true });
        await fs.promises.writeFile(part, text);
        await fs.promises.rename(part, file);
    } catch {
        // Drawn from what was just read; the next render asks again.
    }
    return text;
}

/** The `"*"` answer of an engine's `data` option. `urlOf` is the collection's own address. */
export function projectData(publicDir: string, urlOf: (key: string) => string | undefined): (at: string) => Promise<string | null> {
    return async (at) => {
        const item = split(at);
        if (!item) return null;
        const own = ownDataFile(publicDir, item.key, item.id);
        if (own !== null) return fs.promises.readFile(own, 'utf8');
        const url = urlOf(item.key);
        return url === undefined ? null : hosted(url.replace('{id}', item.id));
    };
}
