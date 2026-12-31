import { gunzipSync } from 'node:zlib';
import path from 'node:path';
import { hashOf, KIT_FILE, type Files } from './kit-source.js';
import { CliError } from './output.js';

// Kits that are not ours: a public GitHub repository, read whole at one commit, or a website's `kit.json`, which lists
// every file with its hash. Nothing of one is run to read it.

/** What was typed, apart: `github:owner/repo/folder/part#ref` or `https://host/kit.json#part`. */
export type KitAddress =
    | { kind: 'github'; owner: string; repo: string; path: string; ref: string | null }
    | { kind: 'web'; url: string; part: string | null };

export interface FetchedKit {
    /** The address again, without the part: what a record keeps and an update asks. */
    from: string;
    /** The commit, or the hash of `kit.json`, that these files are. */
    pin: string;
    files: Files;
    /** The one part that was named, or `null` for the kit. */
    part: string | null;
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);
const MAX_ARCHIVE_BYTES = 100 * 1024 * 1024;
const MAX_FILES = 2000;

export function parseAddress(text: string): KitAddress | null {
    const github = /^(?:github:|https:\/\/github\.com\/)([\w.-]+)\/([\w.-]+?)(?:\.git)?((?:\/[\w.-]+)*)\/?(?:#([\w./-]+))?$/.exec(text);
    if (github) return { kind: 'github', owner: github[1], repo: github[2], path: github[3].replace(/^\/(?:tree\/[^/]+\/?)?/, ''), ref: github[4] ?? /^\/tree\/([^/]+)/.exec(github[3])?.[1] ?? null };
    if (!/^https?:\/\//.test(text)) return null;
    const url = new URL(text);
    const part = decodeURIComponent(url.hash.slice(1)) || null;
    url.hash = '';
    if (url.protocol !== 'https:' && !LOOPBACK.has(url.hostname)) throw new CliError(`${url.href} is not a safe address.`, 'Use one that starts with https://.', 'INVALID_OPTION');
    if (url.username || url.password || url.search) throw new CliError('A kit\'s address has no password or query in it.', undefined, 'INVALID_OPTION');
    if (!url.pathname.endsWith(`/${KIT_FILE}`)) throw new CliError(`${url.href} is not a kit.`, `A website's kit is the address of its ${KIT_FILE}; a repository's is github:owner/repo.`, 'INVALID_OPTION');
    return { kind: 'web', url: url.href, part };
}

export async function fetchKit(address: KitAddress): Promise<FetchedKit> {
    return address.kind === 'github' ? fromGithub(address) : fromWebsite(address);
}

async function get(url: string, missing: string, headers?: Record<string, string>): Promise<Buffer> {
    let response: Response;
    try {
        response = await fetch(url, { signal: AbortSignal.timeout(60_000), ...(headers && { headers }) });
    } catch {
        throw new CliError(`${new URL(url).host} cannot be reached.`, 'Try again with a connection.', 'KITS_UNREACHABLE');
    }
    if (response.status === 404 || response.status === 422) throw new CliError(missing, 'Check the address. A private repository cannot be read.', 'UNKNOWN_KIT');
    if (!response.ok) throw new CliError(`${new URL(url).host} answered ${response.status}.`, response.status === 403 || response.status === 429 ? 'It limits how often it is asked. Try again in a while.' : 'Try again later.', 'KITS_UNREACHABLE');
    if (Number(response.headers.get('content-length')) > MAX_ARCHIVE_BYTES) throw new CliError(`${url} is too big.`, undefined, 'KIT_TOO_BIG');
    return Buffer.from(await response.arrayBuffer());
}

async function fromGithub({ owner, repo, path: inside, ref }: Extract<KitAddress, { kind: 'github' }>): Promise<FetchedKit> {
    const name = `${owner}/${repo}`;
    const commit = (await get(`https://api.github.com/repos/${name}/commits/${encodeURIComponent(ref ?? 'HEAD')}`, `There is no public repository ${name}${ref ? ` with "${ref}" in it` : ''}.`, { Accept: 'application/vnd.github.sha' })).toString('utf8').trim();
    if (!/^[0-9a-f]{40}$/.test(commit)) throw new CliError(`GitHub named no commit for ${name}.`, undefined, 'KITS_UNREACHABLE');
    const all = untar(gunzipSync(await get(`https://codeload.github.com/${name}/tar.gz/${commit}`, `${name} cannot be read.`), { maxOutputLength: 4 * MAX_ARCHIVE_BYTES }));
    // The folder that was named, or the one above when what was named is a part.
    const [dir, part] = all[inside ? `${inside}/${KIT_FILE}` : KIT_FILE] ? [inside, null] : [path.posix.dirname(`/${inside}`).slice(1), path.posix.basename(inside)];
    if (!all[dir ? `${dir}/${KIT_FILE}` : KIT_FILE]) throw new CliError(`${name}${inside ? `/${inside}` : ''} is no kit: it has no ${KIT_FILE}.`, undefined, 'NOT_A_KIT');
    const prefix = dir ? `${dir}/` : '';
    const kept = Object.entries(all).filter(([file]) => file.startsWith(prefix)).map(([file, bytes]) => [file.slice(prefix.length), bytes] as const);
    return { from: `github:${name}${dir ? `/${dir}` : ''}${ref ? `#${ref}` : ''}`, pin: commit, files: Object.fromEntries(ofTheKit(kept)), part };
}

async function fromWebsite({ url, part }: Extract<KitAddress, { kind: 'web' }>): Promise<FetchedKit> {
    const manifest = await get(url, `There is nothing at ${url}.`);
    let listed: unknown;
    try {
        listed = (JSON.parse(manifest.toString('utf8')) as { files?: unknown }).files;
    } catch {
        throw new CliError(`${url} is not JSON.`, undefined, 'NOT_A_KIT');
    }
    const entries = listed && typeof listed === 'object' ? Object.entries(listed as Record<string, unknown>) : [];
    if (entries.length === 0) throw new CliError(`${url} does not list its files.`, 'Its author runs `motionscript kit check --pack`, which writes the list.', 'NOT_A_KIT');
    if (entries.length > MAX_FILES) throw new CliError(`${url} lists more than ${MAX_FILES} files.`, undefined, 'KIT_TOO_BIG');
    const files: Array<readonly [string, Buffer]> = [];
    // A few at a time: it is someone's website.
    for (let i = 0; i < entries.length; i += 6) {
        files.push(...await Promise.all(entries.slice(i, i + 6).map(async ([file, hash]) => {
            if (!safePath(file)) throw new CliError(`${url} names a file outside its folder: ${file}`, undefined, 'KITS_NOT_TRUSTED');
            const bytes = await get(new URL(file.split('/').map(encodeURIComponent).join('/'), url).href, `${url} lists ${file}, which is not there.`);
            if (hashOf(bytes) !== hash) throw new CliError(`${file} is not the file ${url} lists.`, 'Its author changed it and has to run `motionscript kit check --pack` again.', 'KITS_NOT_TRUSTED');
            return [file, bytes] as const;
        })));
    }
    return { from: url, pin: hashOf(manifest).slice(0, 40), files: { ...Object.fromEntries(ofTheKit(files)), [KIT_FILE]: manifest }, part };
}

export const safePath = (file: string): boolean => /^[\w@.() -]+(?:\/[\w@.() -]+)*$/.test(file) && !file.split('/').some((each) => /^\.+$/.test(each) || each.startsWith('.'));

/** What of a folder is the kit's: not its tools, tests or settings. */
export const ofTheKit = (files: ReadonlyArray<readonly [string, Buffer]>) => files.filter(([file]) => safePath(file) && !/(?:^|\/)(?:node_modules|tests?|dist|out)\//.test(file) && !/\.test\.[jt]sx?$/.test(file) && (file.includes('/') || file === KIT_FILE));

/** The regular files of a tar, by path under its one top folder. Links are left out: they could name any file. */
function untar(tar: Buffer): Record<string, Buffer> {
    const out: Record<string, Buffer> = {};
    const field = (at: number, length: number) => tar.toString('utf8', at, at + length).replace(/\0.*$/s, '');
    let long: string | null = null;
    for (let at = 0; at + 512 <= tar.length;) {
        const name = field(at, 100);
        if (!name) break;
        const size = parseInt(field(at + 124, 12).trim() || '0', 8);
        const type = field(at + 156, 1) || '0';
        const body = tar.subarray(at + 512, at + 512 + size);
        at += 512 + Math.ceil(size / 512) * 512;
        // A longer path comes ahead of its file, in a record of its own.
        if (type === 'x') long = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(body.toString('utf8'))?.[1] ?? null;
        else if (type === 'L') long = body.toString('utf8').replace(/\0.*$/s, '');
        else if (type !== 'g') {
            const prefix = field(at - 512 - Math.ceil(size / 512) * 512 + 345, 155);
            const full = long ?? (prefix ? `${prefix}/${name}` : name);
            long = null;
            const file = full.slice(full.indexOf('/') + 1);
            if (type === '0' && safePath(file)) out[file] = Buffer.from(body);
        }
    }
    return out;
}
