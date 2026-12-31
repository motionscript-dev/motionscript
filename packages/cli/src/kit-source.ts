import { createHash } from 'node:crypto';
import path from 'node:path';
import { componentKeyOf, NODE_ASSET_EXTENSIONS, NODE_ENTRY, SHARED_DIR } from '@motionscript/server';
import { blankSource, componentNames, NODE_CONFIG_FILE } from './components.js';
import { CliError } from './output.js';

// A kit as its author keeps it: `kit.json`, a folder per part and the code they share. Ours are written the same way (the
// Studio's `packages/kits/kits/`) and published as one signed index; anyone else's is read from this layout directly.

export const KIT_FILE = 'kit.json';
const MB = 1024 * 1024;
const MAX_FILE_BYTES = 5 * MB;
const MAX_KIT_BYTES = 20 * MB;

/** The file that says what kind of part a folder holds. A part that is one file of any other sort names it in `part.json`. */
const KIND_FILES = {
    component: NODE_ENTRY, shader: 'shader.json', brush: 'brush.json', look: 'look.json', grade: 'grade.json', easing: 'easing.json', path: 'path.json', macro: 'macro.json', layers: 'layers.json',
} as const;
export type PartKind = keyof typeof KIND_FILES | 'asset';

export type Files = Readonly<Record<string, Buffer>>;

/** One part as it is copied, wherever its kit came from. */
export interface SourcePart {
    /** `<kit>/<key>`. */
    id: string;
    key: string;
    kind: PartKind;
    name: string;
    line: string;
    /** Of its own content; the code it shares has a version of its own. */
    version: string;
    needs: string[];
    /** It imports its kit's shared code. */
    shared: boolean;
    /** A component's folder, by path in it, or the one file an asset is. */
    files: Files;
    /** A component's `node.json`. */
    config?: Record<string, unknown>;
    /** What any kind but a component and an asset holds. */
    payload?: Record<string, unknown>;
    camera?: Record<string, unknown>;
    credit?: string;
}

export interface SourceKit {
    id: string;
    name: string;
    line: string;
    parts: SourcePart[];
    /** `shared/`, by path in it. */
    shared: Files | null;
}

export interface KitProblem {
    path: string;
    message: string;
    /** It can be used all the same: a rule for kits that are given away. */
    minor?: boolean;
}

export const hashOf = (data: Buffer | string): string => createHash('sha256').update(data).digest('hex');
export const versionOf = (files: Files, more: unknown = null): string =>
    hashOf(JSON.stringify([Object.keys(files).sort().map((name) => [name, contentHash(name, files[name])]), more])).slice(0, 16);

const TEXT = /\.(?:tsx?|jsx?|json|wgsl|md|csv|tsv|txt)$/i;
export const isText = (file: string): boolean => TEXT.test(file);
/** A checkout on Windows may hold CRLF, which is no change. */
export const contentHash = (file: string, bytes: Buffer): string => hashOf(isText(file) ? bytes.toString('utf8').replace(/\r\n/g, '\n') : bytes);

const CODE = /\.[jt]sx?$/;
const REACHES_OUT = /\b(?:fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon|window|document|globalThis|self|navigator|localStorage|sessionStorage|indexedDB|postMessage|importScripts|eval|Function|process|require)\b|\bimport\s*\(|\bimport\.meta\b/;
const IMPORT = /\b(?:import|export)\s*(?:[\w$*{][^"';]*?\bfrom\s*)?["']([^"']+)["']/g;
const ENGINE_IMPORT = /^@motionscript\/(?:sdk|core|math|code)(?:\/|$)/;
const SUFFIXES = ['', '.tsx', '.ts', '.jsx', '.js', '.json', '/index.tsx', '/index.ts'];

/** What `files` import that is neither theirs, nor `shared`, nor the engine: a relative path nothing answers, or a package. */
export function strayImports(files: Files, shared: Files | null): Array<{ file: string; specifier: string }> {
    const out: Array<{ file: string; specifier: string }> = [];
    for (const [file, bytes] of Object.entries(files)) {
        if (!CODE.test(file)) continue;
        for (const [, specifier] of blankSource(bytes.toString('utf8')).matchAll(IMPORT)) {
            if (ENGINE_IMPORT.test(specifier)) continue;
            if (specifier.startsWith('.')) {
                const wanted = path.posix.normalize(path.posix.join(path.posix.dirname(file), specifier));
                const [among, name] = wanted.startsWith(`../${SHARED_DIR}/`) ? [shared ?? {}, wanted.slice(SHARED_DIR.length + 4)] : [files, wanted];
                if (SUFFIXES.some((suffix) => Object.hasOwn(among, name + suffix))) continue;
            }
            out.push({ file, specifier });
        }
    }
    return out;
}

/** The first thing in each file that reaches out of a component: the network, the page, code made as it runs. */
export function reaching(files: Files): Array<{ file: string; word: string }> {
    return Object.entries(files).flatMap(([file, bytes]) => {
        const found = CODE.test(file) && REACHES_OUT.exec(withoutNames(blankStrings(blankSource(bytes.toString('utf8')))));
        return found ? [{ file, word: found[0] }] : [];
    });
}

/** What a string says is not what the code does. */
const blankStrings = (source: string) => source.replace(/(["'])(?:\\.|(?!\1)[^\\\n])*\1/g, '""');

/** A property may be called what it likes (`window: 0.5`, `s.window`), and so may a variable of the file's own. */
function withoutNames(source: string): string {
    const own = [...source.matchAll(/\b(?:const|let)\s+(\w+)\s*=/g)].map((m) => m[1]);
    const named = source.replace(/(?<!globalThis)\??\.\s*[A-Za-z_$][\w$]*/g, '').replace(/(^|[{,(;]|\breadonly)(\s*)[A-Za-z_$][\w$]*(?=\??\s*:)/gm, '$1$2');
    return own.length ? named.replace(new RegExp(`\\b(?:${own.join('|')})\\b`, 'g'), '') : named;
}

/** The files under `dir/`, by path in it. */
export function under(files: Files, dir: string): Record<string, Buffer> {
    const prefix = dir ? `${dir}/` : '';
    return Object.fromEntries(Object.entries(files).filter(([name]) => name.startsWith(prefix)).map(([name, bytes]) => [name.slice(prefix.length), bytes]));
}

const camel = (slug: string) => slug.replace(/-([a-z0-9])/g, (_, char: string) => char.toUpperCase());
const slugged = (name: string) => componentNames(name).slug;

/** The kit in `files`, and everything that stops it from being given away. Throws only where there is no kit to read. */
export function readKitSource(files: Files, from: string): { kit: SourceKit; problems: KitProblem[] } {
    const problems: KitProblem[] = [];
    const say = (at: string, message: string, minor = false) => problems.push({ path: at, message, ...(minor && { minor }) });
    const json = (file: string): Record<string, unknown> | null => {
        if (!files[file]) return null;
        try {
            const value: unknown = JSON.parse(files[file].toString('utf8'));
            if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
            say(file, 'Holds no object.');
        } catch (error) {
            say(file, `Is not JSON: ${(error as Error).message}`);
        }
        return null;
    };
    const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
    const list = (value: unknown) => (Array.isArray(value) ? value.filter((each): each is string => typeof each === 'string') : []);

    const about = json(KIT_FILE);
    if (!about) throw new CliError(`${from} holds no ${KIT_FILE} that can be read.`, `A kit is a folder with ${KIT_FILE} (\`{ "id", "name", "line", "items" }\`) and a folder for each item.`, 'NOT_A_KIT');
    const id = text(about.id) || slugged(text(about.name));
    if (!/^[a-z][a-z0-9-]*$/.test(id) || !text(about.name)) throw new CliError(`${from}: ${KIT_FILE} needs a "name", and an "id" of small letters, numbers and "-".`, undefined, 'NOT_A_KIT');
    if (!text(about.line)) say(KIT_FILE, 'Has no "line" that says what the kit is for.', true);

    const total = Object.values(files).reduce((sum, bytes) => sum + bytes.length, 0);
    if (total > MAX_KIT_BYTES) say(KIT_FILE, `The kit is ${(total / MB).toFixed(1)} MB; at most ${MAX_KIT_BYTES / MB} are taken.`);
    for (const [file, bytes] of Object.entries(files)) if (bytes.length > MAX_FILE_BYTES) say(file, `Is over ${MAX_FILE_BYTES / MB} MB. Host what is that big and name it as a \`Data.collection\`.`);

    const shared = Object.keys(files).some((file) => file.startsWith(`${SHARED_DIR}/`)) ? under(files, SHARED_DIR) : null;
    const codeProblems = (dir: string, code: Files, beside: Files | null) => {
        for (const { file, specifier } of strayImports(code, beside)) say(`${dir}/${file}`, specifier.startsWith('.') ? `Imports "${specifier}", which is not there.` : `Imports "${specifier}": a kit's code uses the engine and its own files only.`);
        for (const { file, word } of reaching(code)) say(`${dir}/${file}`, `Uses \`${word}\`: a component may not reach the network or the page. Data comes in through \`data\`.`);
    };
    if (shared) codeProblems(SHARED_DIR, shared, null);

    const parts: SourcePart[] = [];
    const items = list(about.items);
    if (items.length === 0) say(KIT_FILE, 'Lists no "items".');
    for (const slug of items) {
        const own = under(files, slug);
        const part = json(`${slug}/part.json`) ?? {};
        const kinds = (Object.keys(KIND_FILES) as Array<keyof typeof KIND_FILES>).filter((kind) => own[KIND_FILES[kind]]);
        const media = text(part.file);
        if (kinds.length + (media ? 1 : 0) !== 1 || slug === SHARED_DIR) {
            say(slug, slug === SHARED_DIR ? 'No part can have this name: it is the shared code\'s.' : kinds.length === 0 && !media ? 'Is no part: it needs a node.tsx, or another kind\'s file.' : 'Holds more than one part.');
            continue;
        }
        const line = text(part.line);
        if (!line) say(`${slug}/part.json`, 'Has no "line" that says what the part is.', true);
        const kind = kinds.at(0) ?? 'asset';
        const common = { kind: kind as PartKind, name: text(part.name) || slug, line, needs: list(part.needs), shared: false };
        if (kind === 'component') {
            const kept = Object.fromEntries(Object.entries(own).filter(([file]) => CODE.test(file) || (file.endsWith('.json') && file.includes('/')) || (file.startsWith('assets/') && NODE_ASSET_EXTENSIONS.includes(path.extname(file).toLowerCase()))));
            const source = own[NODE_ENTRY].toString('utf8');
            const key = componentKeyOf(source);
            if (!key) {
                say(`${slug}/${NODE_ENTRY}`, 'Declares no component key.');
                continue;
            }
            if (!/export\s+default\s/.test(blankSource(source))) say(`${slug}/${NODE_ENTRY}`, 'Has no default export: `export default component2d({ … })`.');
            codeProblems(slug, kept, shared);
            const config = json(`${slug}/${NODE_CONFIG_FILE}`) ?? undefined;
            const view = json(`${slug}/still.json`)?.view as Record<string, unknown> | undefined;
            const uses = Object.entries(kept).some(([file, bytes]) => CODE.test(file) && [...blankSource(bytes.toString('utf8')).matchAll(IMPORT)].some(([, specifier]) => path.posix.join(path.posix.dirname(file), specifier).startsWith(`../${SHARED_DIR}/`)));
            parts.push({ ...common, id: `${id}/${key}`, key, shared: uses, files: kept, version: versionOf(kept, config), ...(config && { config }), ...(view && { camera: view }) });
        } else if (kind === 'asset') {
            if (!own[media] || !NODE_ASSET_EXTENSIONS.includes(path.extname(media).toLowerCase())) {
                say(`${slug}/part.json`, `"${media}" is not a file here that an asset can be.`);
                continue;
            }
            if (!text(part.licence)) say(`${slug}/part.json`, 'Names no "licence" for its file.', true);
            const kept = { [media]: own[media] };
            parts.push({ ...common, id: `${id}/${camel(slug)}`, key: camel(slug), files: kept, version: versionOf(kept), ...(text(part.credit) && { credit: text(part.credit) }) });
        } else {
            const payload = json(`${slug}/${KIND_FILES[kind]}`);
            if (!payload) continue;
            if (kind === 'shader') {
                if (!own['shader.wgsl']) say(slug, 'Has no shader.wgsl.');
                payload.source = own['shader.wgsl']?.toString('utf8').replace(/\r\n/g, '\n') ?? '';
            }
            parts.push({ ...common, id: `${id}/${camel(slug)}`, key: camel(slug), files: {}, payload, version: versionOf({}, payload) });
        }
    }
    for (const part of parts) {
        if (parts.some((other) => other !== part && other.key === part.key)) say(KIT_FILE, `Two parts have the key "${part.key}".`);
        for (const need of part.needs) if (!parts.some(({ id: other }) => other === need)) say(KIT_FILE, `${part.id} needs ${need}, which is not in this kit.`);
    }
    return { kit: { id, name: text(about.name), line: text(about.line), parts, shared }, problems };
}
