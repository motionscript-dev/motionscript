import fs from 'node:fs';
import path from 'node:path';
import type { RenderIssue } from '@motionscript/core';
import type { CheckIssue } from './commands/check.js';
import type { ScannedComponent } from './components.js';
import { CliError } from './output.js';

// A document's shaders in files of their own: `{ "type": "shader", "file": "look/ink.wgsl" }`, from the project's
// folder. The text goes in as the document is read, so the engine, an export and an editor never see a file.

export interface ShaderFile {
    /** From the project's folder, `/`-separated. */
    file: string;
    text: string;
}

const WGSL = /\.wgsl$/i;
const SCRIPTS = new Set(['shader', 'volume', 'surface']);

/** As a component's bundle has it, so that an error can be found in the file. */
const shaderFileText = (text: string) => text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');

const inside = (root: string, file: string) => {
    const from = path.relative(root, file);
    return from !== '' && from !== '..' && !from.startsWith(`..${path.sep}`) && !path.isAbsolute(from);
};

/** The text of `file` of the project in `root`, or what is wrong with naming it. A project may be somebody else's, so nothing outside it is read, through a link either. */
export function readShaderFile(root: string, file: string): { text: string } | { message: string; fix: string } {
    const outside = { message: `"${file}" is outside the project's folder.`, fix: 'Name a file of the project by its path from the project\'s folder, with "/" between folders: "look/ink.wgsl".' };
    if (/^\/|[\\:\0]/.test(file)) return outside;
    const full = path.resolve(root, file);
    if (!inside(path.resolve(root), full)) return outside;
    if (!WGSL.test(file)) return { message: `"${file}" is not a .wgsl file.`, fix: 'A shader is read from a file that ends in .wgsl.' };
    let real: string;
    try {
        real = fs.realpathSync(full);
    } catch {
        return { message: `"${file}" is not there.`, fix: `Write the shader at ${full}, or fix the path: it is from the project's folder.` };
    }
    if (!inside(fs.realpathSync(root), real)) return outside;
    if (!fs.statSync(real).isFile()) return { message: `"${file}" is not a file.`, fix: outside.fix };
    return { text: shaderFileText(fs.readFileSync(real, 'utf8')) };
}

/** `document` with the text of each shader file it names as that shader's `source`, the files, and what is wrong with the others. */
export function withShaderFiles(document: unknown, root: string): { document: unknown; files: ShaderFile[]; issues: CheckIssue[] } {
    const files = new Map<string, ShaderFile>();
    const issues: CheckIssue[] = [];
    const textOf = ({ file, source }: { file: string; source?: unknown }, at: string): string | null => {
        const read = source !== undefined
            ? { message: `A shader is given both a \`file\` ("${file}") and a \`source\`.`, fix: 'Keep one: `file` for a .wgsl file of the project, `source` for the text itself.' }
            : files.get(file) ?? readShaderFile(root, file);
        if ('message' in read) {
            issues.push({ severity: 'error', path: `${at}.file`, ...read });
            return null;
        }
        files.set(file, { file, text: read.text });
        return read.text;
    };
    const walk = (value: unknown, at: string): unknown => {
        if (Array.isArray(value)) {
            const items = value.map((item, i) => walk(item, `${at}[${i}]`));
            return items.some((item, i) => item !== value[i]) ? items : value;
        }
        if (typeof value !== 'object' || value === null) return value;
        const { file, type } = value as { file?: unknown; type?: unknown };
        const text = typeof file === 'string' && (WGSL.test(file) || SCRIPTS.has(type as string)) ? textOf(value as { file: string }, at) : null;
        let changed = text !== null;
        const entries = Object.entries(value).map(([key, own]): [string, unknown] => {
            if (key === 'file' && text !== null) return ['source', text];
            const next = walk(own, at ? `${at}.${key}` : key);
            changed ||= next !== own;
            return [key, next];
        });
        return changed ? Object.fromEntries(entries) : value;
    };
    return { document: walk(document, ''), files: [...files.values()], issues };
}

/** `document` with each shader whose text is that of one of `files` naming it again: what {@link withShaderFiles} undoes. */
export function namingShaderFiles(document: unknown, files: readonly ShaderFile[]): unknown {
    const byText = new Map(files.map(({ file, text }) => [text, file]));
    return byText.size === 0 ? document : JSON.parse(JSON.stringify(document), (_, value: unknown) => {
        const file = typeof value === 'object' && value !== null && !Array.isArray(value) ? byText.get((value as { source?: string }).source ?? '') : undefined;
        return file === undefined ? value : Object.fromEntries(Object.entries(value as object).map(([key, own]) => (key === 'source' ? ['file', file] : [key, own])));
    });
}

/** The `.wgsl` files of the project's components, as an error names them. */
export function componentShaders(components: readonly ScannedComponent[]): ShaderFile[] {
    const found = new Map<string, ShaderFile>();
    for (const { origin, files, shared } of components) {
        for (const [dir, sources] of [[origin, files], [`components/${shared?.kit}/shared`, shared?.files ?? {}]] as const) {
            for (const [rel, text] of Object.entries(sources)) if (WGSL.test(rel)) found.set(`${dir}/${rel}`, { file: `${dir}/${rel}`, text: shaderFileText(text) });
        }
    }
    return [...found.values()];
}

/** An issue, with the file and line of the shader that does not compile where that is a file of the project's. */
export type NamedIssue = Omit<RenderIssue, 'at'> & { file?: string };

/** What the engine ran may hold more than the file did (a finish is put among code of its own), so the file is looked for in it. */
export function namedIssue({ at, ...issue }: RenderIssue, files: readonly ShaderFile[]): NamedIssue {
    if (!at) return issue;
    // The longest first: one file's text may be all of another's with more before it.
    for (const { file, text } of [...files].sort((a, b) => b.text.length - a.text.length)) {
        const from = text.trim() === '' ? -1 : at.source.indexOf(text);
        if (from === -1) continue;
        const line = at.line - (at.source.slice(0, from).split('\n').length - 1);
        if (line < 1 || line > text.split('\n').length) continue;
        const place = `${file}:${line}:${at.column}`;
        return { ...issue, file: place, message: issue.message.replace(/ \(line \d+:\d+\)/, ` (${place})`) };
    }
    return issue;
}

/** Refuses a document for what {@link withShaderFiles} found wrong. */
export function refuseShaderFiles(issues: readonly CheckIssue[]): void {
    if (issues.length > 0) throw new CliError(issues.map(({ path: at, message }) => `${at}: ${message}`).join('\n'), issues[0].fix, 'INVALID_DOCUMENT');
}
