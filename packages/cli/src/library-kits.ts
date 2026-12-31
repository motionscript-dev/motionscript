import { createHash, createPublicKey, verify } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { NODE_ENTRY } from '@motionscript/server';
import { KIT_KEYS, type KitKey } from './kit-keys.js';
import type { Files, SourcePart } from './kit-source.js';
import { CliError } from './output.js';
import { cliVersion, motionscriptHome } from './paths.js';

// The Library kits Motionscript hosts, as the CLI reads them (not the engine's own kits, `kits.ts`). A component runs
// with this process's full access, so nothing is used before its check, a cached copy as much as a downloaded one: the
// index carries Motionscript's signature, and an item or a file has the hash the index (or the item) gives. The format,
// the keys and the search are the Studio's `packages/kits`, repeated here since the two are released apart.

const FORMAT = 1;
/** Of an item that uses its kit's shared code, and of that code. */
const ITEM_FORMAT = 2;
const INDEX_PATH = 'v1/index.json';
const HOSTED = 'https://files.motionscript.dev/kits';
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);
/** How long a cached index answers without asking: an agent runs several commands in a row. */
const FRESH_MS = 10 * 60_000;

export interface KitPart {
    /** `<kit>/<key>`. */
    id: string;
    kit: string;
    key: string;
    kind: string;
    name: string;
    line: string;
    dimension?: '2d' | '3d';
    aliases: string[];
    goodFor: string[];
    notFor: string[];
    look: string[];
    needs: string[];
    /** It imports its kit's shared code, whose version is the kit's. */
    shared?: true;
    commands?: string[];
    camera?: Record<string, unknown>;
    version: string;
    sha256: string;
    /** The oldest engine that can draw it. */
    engine: string;
    still?: string;
    withdrawn?: boolean;
}

export interface KitIndex {
    format: number;
    kits: Array<{ id: string; name: string; line: string; notes: string; items: string[]; shared?: { version: string; sha256: string } }>;
    items: KitPart[];
    /** Kits of other people that were found to do harm: an address, or the start of one, and why. */
    blocked?: Array<{ from: string; why: string }>;
}

export interface KitComponent {
    key: string;
    source: string;
    files: Record<string, string>;
    config: Record<string, unknown> | null;
    /** Its own media by path in its folder, each stored as an asset's bytes are. */
    assets?: Record<string, { path: string; sha256: string }>;
}

export interface KitFile {
    path: string;
    sha256: string;
    mimeType: string;
    fileName: string;
    credit: string;
    licence: string;
}

export interface KitLibrary {
    index: KitIndex;
    /** A part as its author keeps it, whatever its kind. */
    source(part: KitPart): Promise<SourcePart>;
    /** The code a kit's parts share, or `null` for a kit that has none. */
    shared(kit: string): Promise<Files | null>;
    file(part: KitPart): Promise<KitFile & { bytes: Buffer }>;
    /** Its picture, as a file on this machine, or `null` when it cannot be had. */
    picture(part: KitPart): Promise<string | null>;
    /** A folder of this version of a part, for what is worked out from it once. */
    workDir(part: KitPart): string;
}

const sha256 = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');

export function kitsUrl(env: NodeJS.ProcessEnv): string {
    return (env.MOTIONSCRIPT_KITS_URL || HOSTED).replace(/\/+$/, '');
}

function trustedKeys(url: string): readonly KitKey[] {
    const local = LOOPBACK.has(new URL(url).hostname);
    return KIT_KEYS.filter((key) => local || !key.local);
}

function untrusted(message: string): CliError {
    return new CliError(message, 'Nothing was used. Build without kits, or try again later.', 'KITS_NOT_TRUSTED');
}

/** The index in a signed file, or a throw when none of `keys` signed it. */
export function readKitIndex(text: string, keys: readonly KitKey[]): KitIndex {
    let payload: unknown;
    let signatures: unknown;
    try {
        ({ payload, signatures } = JSON.parse(text) as Record<string, unknown>);
    } catch {
        throw untrusted('The kit index is not JSON.');
    }
    const signed = typeof payload === 'string' && Array.isArray(signatures) && signatures.some((entry: { key?: unknown; signature?: unknown }) => {
        const key = keys.find((each) => each.id === entry?.key);
        if (!key || typeof entry.signature !== 'string') return false;
        try {
            const publicKey = createPublicKey({ key: Buffer.from(key.spki, 'base64'), format: 'der', type: 'spki' });
            return verify('sha256', Buffer.from(payload as string), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(entry.signature, 'base64'));
        } catch {
            return false;
        }
    });
    if (!signed) throw untrusted('The kit index is not signed by Motionscript.');
    const index = JSON.parse(payload as string) as KitIndex;
    if (index.format > FORMAT) throw new CliError('These kits need a newer motionscript command.', 'Update @motionscript/cli.', 'KITS_NEED_UPDATE');
    return index;
}

function writeWhole(file: string, bytes: Buffer): void {
    const partial = `${file}.partial-${process.pid}`;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(partial, bytes);
    fs.renameSync(partial, file);
}

/** The hosted kits, kept under `$MOTIONSCRIPT_HOME/kits/<host>/`: what was fetched once needs no network again. */
export async function openKitLibrary(env: NodeJS.ProcessEnv, warn: (text: string) => void): Promise<KitLibrary> {
    const url = kitsUrl(env);
    const root = path.join(motionscriptHome(env), 'kits', new URL(url).host.replace(/[^A-Za-z0-9.-]+/g, '-'));
    const keys = trustedKeys(url);

    const download = async (rel: string): Promise<Buffer> => {
        let response: Response;
        try {
            response = await fetch(`${url}/${rel}`, { signal: AbortSignal.timeout(20_000) });
        } catch {
            throw new CliError('The Library kits cannot be reached.', 'Build without them, or try again with a connection. Parts fetched before still work.', 'KITS_UNREACHABLE');
        }
        if (!response.ok) throw new CliError(`The Library kits answered ${response.status}.`, 'Build without them, or try again later.', 'KITS_UNREACHABLE');
        return Buffer.from(await response.arrayBuffer());
    };

    /** A file whose hash is known: the cached one if it is whole, else a fresh one; anything else is refused. */
    const held = async (rel: string, hash: string): Promise<Buffer> => {
        const file = path.join(root, rel);
        try {
            const bytes = fs.readFileSync(file);
            if (sha256(bytes).startsWith(hash)) return bytes;
        } catch {
            // Not fetched yet.
        }
        const bytes = await download(rel);
        if (!sha256(bytes).startsWith(hash)) throw untrusted(`${rel} is not the file that was signed.`);
        writeWhole(file, bytes);
        return bytes;
    };

    const indexFile = path.join(root, INDEX_PATH);
    const kept = () => readKitIndex(fs.readFileSync(indexFile, 'utf8'), keys);
    const loadIndex = async (): Promise<KitIndex> => {
        try {
            if (Date.now() - fs.statSync(indexFile).mtimeMs < FRESH_MS) return kept();
        } catch {
            // None kept, or not a good one.
        }
        try {
            const bytes = await download(INDEX_PATH);
            const index = readKitIndex(bytes.toString('utf8'), keys);
            writeWhole(indexFile, bytes);
            return index;
        } catch (error) {
            try {
                const index = kept();
                warn(`note: ${(error as Error).message} Using the kits as last fetched.`);
                return index;
            } catch {
                throw error;
            }
        }
    };

    const index = await loadIndex();
    const tooNew = (what: string) => new CliError(`${what} needs a newer motionscript command.`, 'Update @motionscript/cli.', 'KITS_NEED_UPDATE');
    const payload = async <T>(part: KitPart): Promise<T> => {
        const bytes = await held(`v1/items/${part.id}/${part.version}.json`, part.sha256);
        const item = JSON.parse(bytes.toString('utf8')) as { format: number; id: string; kind: string; payload: T };
        if (item.format > ITEM_FORMAT) throw tooNew(part.id);
        if (item.id !== part.id || item.kind !== part.kind) throw untrusted(`${part.id} holds another item.`);
        return item.payload;
    };
    const file = async (part: KitPart) => {
        const found = await payload<KitFile>(part);
        return { ...found, bytes: await held(found.path, found.sha256) };
    };
    return {
        index,
        file,
        source: async (part) => {
            const { id, key, name, line, version, needs, camera, sha256: _, ...rest } = part;
            const common = { id, key, name, line, version, needs, kind: part.kind as SourcePart['kind'], shared: rest.shared === true, ...(camera && { camera }) };
            if (part.kind === 'asset') {
                const { fileName, credit, bytes } = await file(part);
                return { ...common, files: { [fileName]: bytes }, credit };
            }
            if (part.kind !== 'component') return { ...common, files: {}, payload: await payload<Record<string, unknown>>(part) };
            const { source, files, config, assets = {} } = await payload<KitComponent>(part);
            const media = await Promise.all(Object.entries(assets).map(async ([at, { path: from, sha256: hash }]) => [at, await held(from, hash)] as const));
            const code = Object.entries({ ...files, [NODE_ENTRY]: source }).map(([at, text]) => [at, Buffer.from(text)] as const);
            return { ...common, files: Object.fromEntries([...code, ...media]), ...(config && { config }) };
        },
        shared: async (kit) => {
            const shared = index.kits.find((each) => each.id === kit)?.shared;
            if (!shared) return null;
            const found = JSON.parse((await held(`v1/shared/${kit}/${shared.version}.json`, shared.sha256)).toString('utf8')) as { format: number; kit: string; files: Record<string, string> };
            if (found.format > ITEM_FORMAT) throw tooNew(kit);
            if (found.kit !== kit) throw untrusted(`${kit} holds another kit's code.`);
            return Object.fromEntries(Object.entries(found.files).map(([at, text]) => [at, Buffer.from(text)]));
        },
        picture: async (part) => {
            if (!part.still) return null;
            try {
                await held(part.still, path.basename(part.still, path.extname(part.still)));
                return path.join(root, part.still);
            } catch {
                return null;
            }
        },
        workDir: (part) => path.join(root, 'work', part.id, part.version),
    };
}

/** Whether this engine ("2.1.0", a prerelease counting as its release) draws what needs `needed`. */
export function engineDraws(needed: string, engine = cliVersion()): boolean {
    const parts = (version: string) => version.split('-')[0].split('.').map(Number);
    const [has, needs] = [parts(engine), parts(needed)];
    for (let i = 0; i < 3; i++) {
        const gap = (has[i] ?? 0) - (needs[i] ?? 0);
        if (gap !== 0) return gap > 0;
    }
    return true;
}

const STOP = new Set('a an and the of for in on to with that this is are be by as at or its it from into'.split(' '));

const wordsOf = (text: string) =>
    text
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f'\u2019]/g, '')
        .split(/[^\p{L}\p{N}]+/u)
        .filter((word) => word && !STOP.has(word))
        .map((word) => (word.length > 3 ? word.replace(/(?<!s)s$/, '') : word));

function scoreOf(part: KitPart, asked: readonly string[]): number {
    const phrase = asked.join(' ');
    const exact = (texts: readonly string[]) => texts.some((text) => wordsOf(text).join(' ') === phrase);
    const fields: Array<[number, string[]]> = [
        [6, wordsOf(part.name)],
        [5, part.aliases.flatMap(wordsOf)],
        [2, part.goodFor.flatMap(wordsOf)],
        [1.5, wordsOf(part.line)],
        [1, part.look.flatMap(wordsOf)],
    ];
    let total = 0;
    for (const word of asked) {
        let best = 0;
        for (const [weight, has] of fields) {
            if (has.includes(word)) best = Math.max(best, weight);
            else if (word.length > 2 && has.some((each) => each.startsWith(word))) best = Math.max(best, weight * 0.7);
        }
        total += best;
    }
    return total / asked.length + (exact([part.name]) ? 6 : exact(part.aliases) ? 4 : 0);
}

/** The parts that answer `query`, best first. */
export function searchParts(parts: readonly KitPart[], query: string, limit = 6): KitPart[] {
    const asked = wordsOf(query);
    if (asked.length === 0) return [];
    return parts
        .map((part) => ({ part, score: scoreOf(part, asked) }))
        .filter(({ score }) => score >= 1.4)
        .sort((a, b) => b.score - a.score || a.part.id.localeCompare(b.part.id))
        .slice(0, limit)
        .map(({ part }) => part);
}

/** `ids` with everything they need, each once, needs first. */
export function withNeeds(index: KitIndex, ids: readonly string[]): KitPart[] {
    const byId = new Map(index.items.map((part) => [part.id, part]));
    const taken = new Set<string>();
    const out: KitPart[] = [];
    const take = (id: string) => {
        const part = byId.get(id);
        if (!part || taken.has(id)) return;
        taken.add(id);
        part.needs.forEach(take);
        out.push(part);
    };
    ids.forEach(take);
    return out;
}

const REF = /^([a-z0-9-]+\/[A-Za-z0-9]+)@([0-9a-f]{16})$/;

/** `node.json`'s `kit`: the part a component was copied from, and which version of it. An editor reads and writes it too. */
export const kitRecord = (part: Pick<KitPart, 'id' | 'version'>) => `${part.id}@${part.version}`;

export function readKitRecord(config: unknown): { id: string; version: string } | null {
    const kit = (config as { kit?: unknown } | null | undefined)?.kit;
    const match = typeof kit === 'string' ? REF.exec(kit) : null;
    return match ? { id: match[1], version: match[2] } : null;
}
