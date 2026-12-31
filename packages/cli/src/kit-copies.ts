import fs from 'node:fs';
import path from 'node:path';
import { NODE_ENTRY, SHARED_DIR } from '@motionscript/server';
import { COMPONENTS_DIR, componentNames, NODE_CONFIG_FILE } from './components.js';
import { contentHash, isText, type SourceKit, type SourcePart } from './kit-source.js';
import { CliError } from './output.js';
import { CODE_ENTRY, DEFAULT_DOCUMENT } from './project.js';

// The copies of kit parts a project holds. In a folder with a document they are `components/<kit>/<part>/`; in code they are
// `motionscript/<kit>/<part>/` with an `index.ts` that exports them. `kits.json` beside them says what each came from and
// how its files were when they were written, so an update can tell an edited file from an untouched one.

export const RECORD_FILE = 'kits.json';
const CODE_DIR = 'motionscript';
const INDEX_FILE = 'index.ts';

export interface PartRecord {
    version: string;
    /** Relative to the project's root, each with the hash it was written with. */
    files: Record<string, string>;
}

export interface KitRecord {
    /** `motionscript`, or the address of a kit that is not ours. */
    from: string;
    /** The commit, or the hash of the site's `kit.json`, these files are. Ours have versions instead. */
    pin?: string;
    /** The version of its shared code. */
    shared?: PartRecord;
    parts: Record<string, PartRecord>;
}

export interface KitsRecord {
    format: 1;
    kits: Record<string, KitRecord>;
}

export interface CopyTarget {
    mode: 'document' | 'code';
    root: string;
    /** Where the kits' folders are, relative to `root`, `/`-separated. */
    dir: string;
    /** Where files the video shows or plays are, relative to `root`. */
    publicDir: string;
}

/** Where copies go from `cwd`: the folder's document, or the package around it. */
export function copyTarget(cwd: string): CopyTarget {
    const has = (dir: string, name: string) => fs.existsSync(path.join(dir, name));
    for (let root = path.resolve(cwd); ; root = path.dirname(root)) {
        const code = has(root, 'package.json');
        if (has(root, DEFAULT_DOCUMENT) && !has(root, CODE_ENTRY)) return { mode: 'document', root, dir: COMPONENTS_DIR, publicDir: 'public' };
        if (code) {
            const kept = [`src/${CODE_DIR}`, CODE_DIR].find((dir) => has(root, `${dir}/${RECORD_FILE}`));
            return { mode: 'code', root, dir: kept ?? (has(root, 'src') ? `src/${CODE_DIR}` : CODE_DIR), publicDir: 'public' };
        }
        if (has(root, '.git') || path.dirname(root) === root) {
            // A folder with neither yet: a document's, as every other command takes it.
            return { mode: 'document', root: path.resolve(cwd), dir: COMPONENTS_DIR, publicDir: 'public' };
        }
    }
}

export function readRecord(target: CopyTarget): KitsRecord {
    const file = path.join(target.root, target.dir, RECORD_FILE);
    if (!fs.existsSync(file)) return { format: 1, kits: {} };
    try {
        const record = JSON.parse(fs.readFileSync(file, 'utf8')) as KitsRecord;
        if (record?.format === 1 && record.kits) return record;
    } catch {
        // Said below.
    }
    throw new CliError(`${target.dir}/${RECORD_FILE} cannot be read.`, 'Restore it from version control, or delete it: the copies stay, and are no longer linked to their kits.', 'INVALID_RECORD');
}

export function writeRecord(target: CopyTarget, record: KitsRecord): void {
    const sorted = <T>(entries: Record<string, T>) => Object.fromEntries(Object.entries(entries).sort(([a], [b]) => (a < b ? -1 : 1)));
    const kits = sorted(Object.fromEntries(Object.entries(record.kits).map(([id, kit]) => [id, { ...kit, parts: sorted(kit.parts) }])));
    write(target, `${target.dir}/${RECORD_FILE}`, Buffer.from(`${JSON.stringify({ format: 1, kits }, null, 2)}\n`));
}

/** What a part of a kind that is not a component is used as. */
export const VALUE_USES: Record<string, string> = {
    fill: 'a `fill`', effect: 'one of a node\'s `effects`', brush: 'a stroke\'s `brush`', surface: 'a 3D object\'s `surface`', stroke: 'a `stroke`, with a `fill` of its own', grade: 'the `preset` of an image or video fill',
    easing: 'the `args` of a command\'s `easing`, with `kind: "custom"`', path: 'props of a `path` node', macro: 'commands', layers: 'nodes and commands', environment3d: 'props of a `canvas3d`', rig3d: 'props of a `canvas3d`', camera3d: 'props of a `canvas3d`', material3d: 'props of a 3D object',
};

/** What a part holds as a scene takes it, and what it is used as; `null` for one only the app can use. */
export function valueOf({ kind, payload }: SourcePart): { value: unknown; use: string } | null {
    if (!payload) return null;
    const as = (value: unknown, use: string) => ({ value, use: VALUE_USES[use] ?? `props (${use})` });
    if (kind === 'shader') {
        const { scope, source, uniforms, backdrop } = payload as { scope: string; source: string; uniforms?: object; backdrop?: boolean };
        if (scope === 'surface') return as({ source, uniforms }, 'surface');
        return as({ type: 'shader', source, uniforms, ...(backdrop && { mode: 'backdrop' }) }, scope);
    }
    if (kind === 'brush') return as(payload.look, 'stroke');
    if (kind === 'look') return as(payload.values, String(payload.family));
    if (kind === 'easing') return as(payload.curve, 'easing');
    if (kind === 'path') return as({ data: payload.data, fill: payload.fills, stroke: payload.strokes }, 'path');
    // A grade made in the app is in its panel's own units; `preset` is the same one as the engine reads it.
    if (kind === 'grade') return payload.preset ? as(payload.preset, 'grade') : null;
    return kind === 'macro' || kind === 'layers' ? as(payload.payload, kind) : null;
}

export const partSlug = (part: Pick<SourcePart, 'key'>): string => componentNames(part.key).slug;

/** A string as source: the lines of a shader stay lines. */
const literal = (value: unknown): string => {
    const lines: string[] = [];
    const json = JSON.stringify(value, (_, each: unknown) => (typeof each === 'string' && each.includes('\n') ? `\u0000${lines.push(each) - 1}` : each), 4);
    return json.replace(/"\\u0000(\d+)"/g, (_, at: string) => `\`${lines[Number(at)].replace(/[`\\]|\$(?=\{)/g, '\\$&')}\``);
};

/** Every file `part` is copied as, by path from the project's root. */
export function filesOf(target: CopyTarget, kit: string, part: SourcePart, record?: string): Record<string, Buffer> {
    const base = `${target.dir}/${kit}`;
    const slug = partSlug(part);
    const media = `${target.publicDir}/kits/${kit}`;
    if (part.kind === 'asset') return Object.fromEntries(Object.entries(part.files).map(([file, bytes]) => [`${media}/${path.posix.basename(file)}`, bytes]));
    if (part.kind !== 'component') {
        const found = valueOf(part);
        if (!found) return {};
        return target.mode === 'code'
            ? { [`${base}/${slug}.ts`]: Buffer.from(`/** ${part.name}. ${part.line} It is ${found.use.replace(/`/g, '')}. */\nexport default ${literal(found.value)};\n`) }
            : { [`${base}/${slug}.json`]: Buffer.from(`${JSON.stringify(found.value, null, 2)}\n`) };
    }
    const out: Record<string, Buffer> = {};
    for (const [file, bytes] of Object.entries(part.files)) {
        if (target.mode === 'code' && !isCode(file) && !file.endsWith('.json')) {
            // Not every build tool can import such a file: it goes where the video's files are, and a file beside it says where that is.
            const src = `kits/${kit}/${slug}/${file.replace(/^assets\//, '')}`;
            out[`${target.publicDir}/${src}`] = bytes;
            out[`${base}/${slug}/${file}.ts`] = Buffer.from(`export default ${JSON.stringify(src)};\n`);
        } else {
            out[`${base}/${slug}/${file}`] = bytes;
        }
    }
    // A host's inspector reads it; code has none.
    if (target.mode === 'document' && (part.config || record)) out[`${base}/${slug}/${NODE_CONFIG_FILE}`] = Buffer.from(`${JSON.stringify({ ...part.config, ...(record && { kit: record }) }, null, 2)}\n`);
    return out;
}

const isCode = (file: string) => /\.[jt]sx?$/.test(file);

export const sharedFilesOf = (target: CopyTarget, kit: SourceKit): Record<string, Buffer> =>
    Object.fromEntries(Object.entries(kit.shared ?? {}).map(([file, bytes]) => [`${target.dir}/${kit.id}/${SHARED_DIR}/${file}`, bytes]));

export type ChangeState = 'new' | 'changed' | 'edited' | 'removed' | 'same';

export interface FileChange {
    file: string;
    /** `edited`: it is not as it was written, so what it holds now is someone's own work. */
    state: ChangeState;
    before: Buffer | null;
    after: Buffer | null;
}

/** What writing `after` over what `held` last wrote would do to each file. */
export function changesTo(target: CopyTarget, after: Record<string, Buffer>, held: Record<string, string> = {}): FileChange[] {
    const at = (file: string) => {
        const full = path.join(target.root, file);
        return fs.existsSync(full) ? fs.readFileSync(full) : null;
    };
    const out: FileChange[] = Object.entries(after).map(([file, bytes]) => {
        const before = at(file);
        const now = before && contentHash(file, before);
        const state = !before ? 'new' : now === contentHash(file, bytes) ? 'same' : now === held[file] ? 'changed' : 'edited';
        return { file, state, before, after: bytes };
    });
    for (const [file, hash] of Object.entries(held)) {
        if (Object.hasOwn(after, file)) continue;
        const before = at(file);
        if (before) out.push({ file, state: contentHash(file, before) === hash ? 'removed' : 'edited', before, after: null });
    }
    return out;
}

export function apply(target: CopyTarget, change: FileChange): void {
    if (change.after) write(target, change.file, change.after);
    else fs.rmSync(path.join(target.root, change.file), { force: true });
}

/** What a record says of `files` once `changes` were made to them; a file left as someone edited it keeps the hash it had. */
export function recorded(files: Record<string, Buffer>, version: string, held: Record<string, string> = {}, kept: ReadonlySet<string> = new Set()): PartRecord {
    return {
        version,
        files: Object.fromEntries(Object.entries(files).flatMap(([file, bytes]) => (!kept.has(file) ? [[file, contentHash(file, bytes)]] : held[file] ? [[file, held[file]]] : []))),
    };
}

function write(target: CopyTarget, file: string, bytes: Buffer): void {
    const full = path.resolve(target.root, file);
    if (!full.startsWith(path.resolve(target.root) + path.sep)) throw new CliError(`A kit names a file outside the project: ${file}`, undefined, 'KITS_NOT_TRUSTED');
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, bytes);
}

const pascal = (key: string) => key[0].toUpperCase() + key.slice(1);

/** Rewrites a code project's `index.ts` from the record: every component by name and in `nodes`, every other part by its key. */
export function writeIndex(target: CopyTarget, { kits }: KitsRecord): void {
    if (target.mode !== 'code') return;
    const found = Object.entries(kits).sort(([a], [b]) => (a < b ? -1 : 1)).flatMap(([kit, { parts }]) => Object.keys(parts).sort().map((key) => {
        const slug = partSlug({ key });
        const component = Object.keys(parts[key].files).some((file) => file === `${target.dir}/${kit}/${slug}/${NODE_ENTRY}`);
        const module = component ? `./${kit}/${slug}/node` : Object.keys(parts[key].files).some((file) => file === `${target.dir}/${kit}/${slug}.ts`) ? `./${kit}/${slug}` : null;
        const media = module ? null : Object.keys(parts[key].files)[0]?.slice(target.publicDir.length + 1);
        return { kit, name: component ? pascal(key) : key, component, module, media };
    }));
    // Two kits may each have a brick.
    const named = found.map((each) => ({ ...each, name: found.some((other) => other !== each && other.name === each.name) ? (each.component ? pascal(componentNames(each.kit).key) : componentNames(each.kit).key) + pascal(each.name) : each.name }));
    const modules = named.filter((each) => each.module);
    const lines = [
        '// Written by `motionscript add` and `motionscript update`: change the parts, not this file.',
        ...modules.map(({ name, module }) => `import ${name} from ${JSON.stringify(module)};`),
        '',
        ...(modules.length ? [`export { ${modules.map(({ name }) => name).join(', ')} };`] : []),
        ...named.filter((each) => each.media).map(({ name, media }) => `export const ${name} = ${JSON.stringify(media)};`),
        '',
        '/** Every component added, for an engine\'s `nodes`. */',
        `export const nodes = [${named.filter((each) => each.component).map(({ name }) => name).join(', ')}];`,
        '',
    ];
    write(target, `${target.dir}/${INDEX_FILE}`, Buffer.from(lines.join('\n')));
}

/** `before` and `after` line by line, as a unified diff; a line that says so for a file that is no text. */
export function diffText({ file, before, after }: FileChange, context = 3): string {
    if (!isText(file)) return `${file}: ${before ? `${before.length} bytes` : 'new'} to ${after ? `${after.length} bytes` : 'gone'}`;
    const lines = (bytes: Buffer | null) => (bytes ? bytes.toString('utf8').replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n') : []);
    const [a, b] = [lines(before), lines(after)];
    const edits = lineEdits(a, b);
    const changed = edits.flatMap(({ op }, i) => (op === ' ' ? [] : [i]));
    const out = [`--- ${file}`, `+++ ${file}`];
    for (let i = 0; i < changed.length; i++) {
        const start = Math.max(0, changed[i] - context);
        while (i + 1 < changed.length && changed[i + 1] - changed[i] <= context * 2) i++;
        const hunk = edits.slice(start, changed[i] + context + 1);
        out.push(`@@ -${hunk.find((each) => each.a)?.a ?? 0},${hunk.filter((each) => each.op !== '+').length} +${hunk.find((each) => each.b)?.b ?? 0},${hunk.filter((each) => each.op !== '-').length} @@`, ...hunk.map(({ op, line }) => op + line));
    }
    return out.join('\n');
}

interface LineEdit {
    op: ' ' | '-' | '+';
    line: string;
    /** Its number before, and after, from 1. */
    a?: number;
    b?: number;
}

/** The longest run of lines both have, by table; what is the same at either end is taken off first, so the table stays small. */
function lineEdits(a: readonly string[], b: readonly string[]): LineEdit[] {
    let head = 0;
    while (head < a.length && head < b.length && a[head] === b[head]) head++;
    let tail = 0;
    while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
    const [m, n] = [a.length - head - tail, b.length - head - tail];
    const same = (from: number, to: number): LineEdit[] => Array.from({ length: to - from }, (_, i) => ({ op: ' ', line: a[from + i], a: from + i + 1, b: from + i + 1 }));
    const out = same(0, head);
    if (m * n > 4_000_000) {
        out.push(...a.slice(head, head + m).map((line, i): LineEdit => ({ op: '-', line, a: head + i + 1 })), ...b.slice(head, head + n).map((line, i): LineEdit => ({ op: '+', line, b: head + i + 1 })));
    } else {
        const best = new Uint32Array((m + 1) * (n + 1));
        for (let i = m - 1; i >= 0; i--) {
            for (let j = n - 1; j >= 0; j--) best[i * (n + 1) + j] = a[head + i] === b[head + j] ? best[(i + 1) * (n + 1) + j + 1] + 1 : Math.max(best[(i + 1) * (n + 1) + j], best[i * (n + 1) + j + 1]);
        }
        for (let i = 0, j = 0; i < m || j < n;) {
            if (i < m && j < n && a[head + i] === b[head + j]) out.push({ op: ' ', line: a[head + i], a: head + ++i, b: head + ++j });
            else if (i < m && (j === n || best[(i + 1) * (n + 1) + j] >= best[i * (n + 1) + j + 1])) out.push({ op: '-', line: a[head + i], a: head + ++i });
            else out.push({ op: '+', line: b[head + j], b: head + ++j });
        }
    }
    for (let i = 0; i < tail; i++) out.push({ op: ' ', line: a[a.length - tail + i], a: a.length - tail + i + 1, b: b.length - tail + i + 1 });
    return out;
}
