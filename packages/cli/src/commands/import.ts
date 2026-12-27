import fs from 'node:fs';
import path from 'node:path';
import { DOCUMENT_FORMAT_VERSION } from '@motionscript/core';
import type { ImportResult, Step } from '@motionscript/ui-import';
import { numberFlag, parseSize } from '../args.js';
import type { Context } from '../context.js';
import { cacheFamilies, copyFamily } from '../font-cache.js';
import { DEFAULT_FAMILY, scanAssets } from '../manifest.js';
import { CliError, type Outcome } from '../output.js';
import { FONTS_DIR } from '../paths.js';
import { DEFAULT_DOCUMENT, readDocument, resolveProject } from '../project.js';

const USAGE = 'motionscript import <url | page.html | Component.tsx> [video.json]';
const ACTIONS = ['click', 'hover', 'type', 'press', 'scroll', 'wait'];

interface Track {
    id: string;
    name?: string;
    startAt: number;
    duration: number;
    clip: unknown;
}

/** `--steps`: a JSON array, or a file holding one. */
function readSteps(value: string | undefined, cwd: string): Step[] {
    if (value === undefined) return [];
    const text = value.trimStart().startsWith('[') ? value : fs.readFileSync(path.resolve(cwd, value), 'utf8');
    let steps: unknown;
    try {
        steps = JSON.parse(text);
    } catch (error) {
        throw new CliError(`--steps is not JSON: ${(error as Error).message}`, `--steps '[{"action":"click","target":"text=Sign in"}]'`, 'INVALID_OPTION');
    }
    if (!Array.isArray(steps) || !steps.every((s) => s && ACTIONS.includes((s as Step).action))) {
        throw new CliError(`--steps is a list of {action, target?, text?, amount?}; action is one of ${ACTIONS.join(', ')}.`, undefined, 'INVALID_OPTION');
    }
    return steps as Step[];
}

const slugOf = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'ui';

function nameOf(source: string): string {
    if (!/^https?:/.test(source)) return path.basename(source, path.extname(source));
    const url = new URL(source);
    return url.pathname.split('/').filter(Boolean).pop() ?? url.hostname;
}

async function capture(ctx: Context, source: string, size: { width: number; height: number }, fps: number, prefix: string): Promise<ImportResult> {
    const { flags, cwd } = ctx.inv;
    const [{ importUi }, { launchChrome, serve }, { bundlePage }] = await Promise.all([import('@motionscript/ui-import'), import('@motionscript/ui-import/chrome'), import('@motionscript/ui-import/bundle')]);
    const web = /^https?:\/\//.test(source);
    const file = web ? null : path.resolve(cwd, source);
    if (file && !fs.existsSync(file)) throw new CliError(`${file} does not exist.`, USAGE, 'FILE_NOT_FOUND');
    const kind = file ? path.extname(file).toLowerCase() : '';
    const css = flags.css?.split(',').map((f) => path.resolve(cwd, f.trim()));
    const steps = readSteps(flags.steps, cwd);
    const notes: string[] = [];

    let server: Awaited<ReturnType<typeof serve>> | null = null;
    let url = source;
    if (file && ['.html', '.htm'].includes(kind)) {
        server = await serve([path.dirname(file)]);
        url = `${server.origin}/${encodeURIComponent(path.basename(file))}`;
    } else if (file && ['.tsx', '.jsx', '.ts', '.js'].includes(kind)) {
        const bundle = await bundlePage({ file, css, component: flags.export });
        notes.push(...bundle.warnings);
        server = await serve(bundle.roots, { '/__ui-import.html': bundle.html });
        url = `${server.origin}/__ui-import.html`;
    } else if (file) {
        throw new CliError(`${path.basename(file)} is not a page or a component.`, USAGE, 'INVALID_OPTION');
    }

    const chrome = await launchChrome().catch(async (error: Error) => {
        await server?.close();
        throw new CliError(error.message, undefined, 'NO_BROWSER');
    });
    try {
        await chrome.load(url);
        const faces = [400, 500, 700].map((weight) => ({ weight, base64: fs.readFileSync(path.join(FONTS_DIR, DEFAULT_FAMILY.toLowerCase(), `${DEFAULT_FAMILY.toLowerCase()}-${weight}.ttf`)).toString('base64') }));
        const result = await importUi(chrome.cdp, {
            ...size,
            fps,
            steps,
            idPrefix: prefix,
            selector: flags.selector,
            scale: numberFlag(flags.scale, 'scale', (n) => n > 0 && n <= 8),
            theme: flags.dark ? 'dark' : undefined,
            cursor: flags['no-cursor'] ? false : undefined,
            fallbackFont: { family: DEFAULT_FAMILY, faces },
        });
        result.warnings.unshift(...notes);
        return result;
    } finally {
        await chrome.close();
        await server?.close();
    }
}

/** Each web font the UI uses into `public/fonts`, from what is there already or from Google Fonts. */
async function addFontFiles(ctx: Context, result: ImportResult, publicDir: string): Promise<string[]> {
    const declared = new Set(Object.values(scanAssets(publicDir, { ffprobe: null }).manifest.font).map((f) => f.fontFamily.toLowerCase()));
    const wanted = result.fonts.map((f) => f.family).filter((family) => !declared.has(family.toLowerCase()) && family.toLowerCase() !== DEFAULT_FAMILY.toLowerCase());
    if (!wanted.length) return [];
    const { cached, failed } = await cacheFamilies(ctx.env, wanted);
    for (const family of cached) copyFamily(family, publicDir);
    for (const { family } of failed) {
        // An unknown family would fail `check` and draw as nothing in particular, so it falls back by name.
        for (const node of result.nodes) if (node.props.fontFamily === family) node.props.fontFamily = DEFAULT_FAMILY;
        result.warnings.push(`"${family}" is not on Google Fonts, so its text is set in ${DEFAULT_FAMILY}. To keep it, put its .ttf files in public/fonts/ and import again.`);
    }
    return cached.map((f) => f.family);
}

/** `import`: web UI as a scene of editable layers, with the motion its own CSS plays. */
export async function importCommand(ctx: Context): Promise<Outcome> {
    const { flags, positionals, cwd } = ctx.inv;
    const [source, file] = positionals;
    if (!source) throw new CliError('Name what to import.', USAGE, 'INVALID_OPTION');
    const documentPath = path.resolve(cwd, file ?? DEFAULT_DOCUMENT);
    const exists = fs.existsSync(documentPath);
    const project = exists ? resolveProject(cwd, documentPath) : { publicDir: path.join(path.dirname(documentPath), 'public') };
    const document = (exists
        ? readDocument(documentPath)
        : { formatVersion: DOCUMENT_FORMAT_VERSION, kind: 'project', name: path.basename(path.dirname(documentPath)), fps: numberFlag(flags.fps, 'fps') ?? 60, viewport: parseSize(flags.size), tracks: [] }) as { fps?: number; viewport?: { width: number; height: number }; tracks?: Track[] };
    if (!Array.isArray(document.tracks) || !document.viewport) {
        throw new CliError(`${path.basename(documentPath)} is not a video project: it has no tracks or viewport.`, 'Import into a video.json, as `motionscript init` writes.', 'INVALID_DOCUMENT');
    }

    const name = flags.name ?? nameOf(source);
    const slug = slugOf(name);
    const id = `ui-${slug}`;
    const result = await capture(ctx, source, document.viewport, document.fps ?? 60, `${slug}-`);

    const fonts = await addFontFiles(ctx, result, project.publicDir);
    const folder = `ui/${slug}`;
    if (result.images.length) fs.mkdirSync(path.join(project.publicDir, folder), { recursive: true });
    for (const image of result.images) fs.writeFileSync(path.join(project.publicDir, folder, image.name), Buffer.from(image.base64, 'base64'));
    const stored = new Set(result.images.map((i) => i.name));
    for (const node of result.nodes) {
        if (!Array.isArray(node.props.fill)) continue;
        for (const layer of node.props.fill as Array<{ type: string; src?: string }>) if (layer.type === 'image' && stored.has(layer.src!)) layer.src = `${folder}/${layer.src}`;
    }

    const clip = { kind: 'composition', nodes: [{ id: '', type: 'canvas2d', parentId: null, layerOrder: 0, props: {} }, ...result.nodes], commands: result.commands };
    const at = flags.at === undefined ? undefined : numberFlag(flags.at.replace(/s$/, ''), 'at', (n) => n >= 0);
    const old = document.tracks.findIndex((t) => t.id === id);
    const end = document.tracks.reduce((max, t) => Math.max(max, t.startAt + t.duration), 0);
    const track: Track = { id, name, startAt: at ?? (old >= 0 ? document.tracks[old].startAt : end), duration: result.duration, clip };
    if (old >= 0) document.tracks[old] = track;
    else document.tracks.push(track);
    fs.mkdirSync(path.dirname(documentPath), { recursive: true });
    fs.writeFileSync(documentPath, `${JSON.stringify(document, null, 2)}\n`);

    const out = path.resolve(cwd, flags.out ?? path.join(path.dirname(documentPath), 'out', 'import', slug));
    fs.mkdirSync(out, { recursive: true });
    const references = result.references.map((reference, i) => {
        const to = path.join(out, `browser-${String(i + 1).padStart(2, '0')}.png`);
        fs.writeFileSync(to, Buffer.from(reference.base64, 'base64'));
        // Scene time to video time, which is what `still --at` takes.
        return { path: to, at: Math.round((track.startAt + Math.min(reference.at, result.duration - 0.05)) * 100) / 100 };
    });

    const near = path.relative(cwd, documentPath);
    const compare = `motionscript still ${near.startsWith('..') ? documentPath : near || DEFAULT_DOCUMENT} --at ${references.map((r) => `${r.at}s`).join(',')} --scale 1`;
    return {
        json: { document: documentPath, track: id, replaced: old >= 0, startAt: track.startAt, duration: result.duration, layers: result.nodes.length, commands: result.commands.length, fonts, references, warnings: result.warnings, compare },
        text: [
            `${old >= 0 ? 'Replaced' : 'Added'} scene "${name}" (${id}) in ${documentPath}: ${result.nodes.length} layers, ${result.commands.length} commands, ${result.duration.toFixed(2)}s from ${track.startAt}s.`,
            `Every id starts with "${slug}-". The browser's own picture after each step:`,
            ...references.map((r) => `  ${r.path}  (video time ${r.at}s)`),
            `Compare the engine against them: ${compare}`,
            ...result.warnings.map((w) => `note: ${w}`),
        ].join('\n'),
    };
}
