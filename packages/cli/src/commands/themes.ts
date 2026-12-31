import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
    checkTheme, describeRule, detectThemeFormat, fromDesignSystem, fromDtcg, fromFigmaVariables, mergeTheme, slugId, themeSheet, toDesignSystem, toDtcg, toFigmaVariables, toFrameMd,
    type Theme,
} from '@motionscript/sdk/theme';
import type { Context } from '../context.js';
import { CliError, type Outcome } from '../output.js';
import { encodePng } from '@motionscript/server';
import { scanComponents } from '../components.js';
import { cacheFamilies } from '../font-cache.js';
import { scanAssets } from '../manifest.js';
import { THEMES_DIR } from '../paths.js';
import { decodePng } from '../png.js';
import { openEngine, readDocument } from '../project.js';
import { composeSheet, resizePicture } from '@motionscript/runtime';
import { lastFrame, specimenDocument } from '../theme-sheet.js';
import { baseOf, compile, loadThemes, matchesTag, PROJECT_THEMES, readRecent, resolveTheme, sourceOf, sourceTheme, themeFiles, themeGuide, tokensFor, type PlateFiles } from '../themes.js';

/**
 * `themes [--tag t]`: the library; `themes <id>`: one theme as its guide and names, whole with `--all`, one of its
 * scenes with `--plate`; `themes sheet <id>`: its picture sheet; `themes import|export`: other formats.
 */
export async function themes(ctx: Context): Promise<Outcome> {
    const { flags, positionals } = ctx.inv;
    if (positionals[0] === 'import') return importTheme(ctx);
    if (positionals[0] === 'export') return exportTheme(ctx);
    if (positionals[0] === 'sheet') return sheet(ctx);
    const library = loadThemes();
    if (positionals[0]) return oneTheme(ctx, positionals[0]);
    const recent = readRecent(ctx.env);
    const listed = library.filter((t) => matchesTag(t, flags.tag)).map((t) => {
        const tokens = compile(t);
        return {
            id: t.id,
            name: t.name,
            description: t.description ?? '',
            tags: t.tags ?? {},
            colors: Object.fromEntries(t.colors.map((c) => [c.id, tokens.colors?.[c.id]])),
            fonts: (t.fonts ?? []).map((f) => f.family),
            entrance: t.motion?.entrance?.kind ?? null,
            finishes: (t.finishes ?? []).map((f) => f.id),
            sheet: themeFiles(t, THEMES_DIR).sheet ?? null,
            lastUsed: recent.find((p) => p.id === t.id)?.at ?? null,
        };
    });
    const width = Math.max(...listed.map((t) => t.id.length), 2);
    const words = (value: string | string[] | undefined) => (Array.isArray(value) ? value : value ? [value] : []);
    return {
        json: { themes: listed },
        text: listed.length === 0
            ? `No theme is tagged "${flags.tag}".`
            : [
                ...listed.map((t) => `${t.id.padEnd(width)}  ${words(t.tags.energy).join(', ').padEnd(6)}  ${[...words(t.tags.mood), ...words(t.tags.use)].join(', ')}\n${' '.repeat(width + 2)}${t.description}${t.sheet ? `\n${' '.repeat(width + 2)}${t.sheet}` : ''}`),
                '',
                'Look at the picture sheets to choose. `motionscript themes <id>` gives a theme\'s guide and names, `themes <id> --plate <plate>` one of its scenes;',
                '`init --theme <id|auto|path>` starts a project in one; `still --theme a,b,c` renders a frame in each; `themes sheet <id|path>` draws the sheet of a theme of your own;',
                '`themes import <file>` reads DTCG, Figma variables or a design-system tokens.json; `themes export <id> --to dtcg|figma|design-system|sheet|frame` writes them.',
            ].join('\n'),
    };
}

/** A theme by id (the project's own `themes/` first) or path, with the base it extends and the folder its file is in. */
function findTheme(ctx: Context, value: string): { theme: Theme; base?: Theme; merged: Theme; dir: string; own: boolean } {
    const { cwd } = ctx.inv;
    const library = loadThemes();
    const mine = sourceTheme(cwd, value.trim(), library);
    const { theme, file } = mine?.file ? { theme: mine.theme, file: mine.file } : resolveTheme(library, value, cwd);
    const dir = file ? path.dirname(file) : THEMES_DIR;
    const base = mine?.file ? mine.base : baseOf(theme, library, file ? [dir] : []);
    return { theme, base, merged: base ? mergeTheme(base, theme) : theme, dir, own: file !== undefined };
}

function oneTheme(ctx: Context, value: string): Outcome {
    const { flags } = ctx.inv;
    const { theme, base, merged, dir } = findTheme(ctx, value);
    if (flags.all) return { json: theme, text: JSON.stringify(theme, null, 2) };
    const files = themeFiles(merged, dir);
    if (flags.plate !== undefined) {
        const plate = files.plates.find((p) => p.id === flags.plate);
        const known = files.plates.filter((p) => p.document).map((p) => p.id);
        if (!plate?.document) throw new CliError(`${merged.name} has no plate "${flags.plate}".`, known.length ? `Its plates: ${known.join(', ')}.` : 'It has none: plates are documents in themes/<id>/.', 'INVALID_OPTION');
        return {
            json: { id: plate.id, name: plate.name, usage: plate.usage ?? '', parts: plate.parts ?? [], picture: plate.picture ?? null, file: plate.document, document: readDocument(plate.document) },
            text: fs.readFileSync(plate.document, 'utf8').trimEnd(),
        };
    }
    const tokens = compile(theme, { base });
    const suits = (style: string) => Object.entries(merged.components ?? {}).filter(([, id]) => id === style).map(([type]) => type);
    return {
        json: {
            id: merged.id, name: merged.name, revision: merged.revision, description: merged.description ?? '', guide: merged.guide ?? '',
            sheet: files.sheet ?? null,
            plates: files.plates,
            styles: (merged.styles ?? []).map(({ id, usage }) => ({ id, usage, for: suits(id) })),
            finishes: (merged.finishes ?? []).map(({ id, usage }) => ({ id, usage })),
            colors: merged.colors.map(({ id, usage }) => ({ id, value: tokens.colors?.[id], usage })),
            text: merged.text.map(({ id, usage, fontSize }) => ({ id, usage, fontSize })),
            fonts: (merged.fonts ?? []).map(({ family, weights }) => ({ family, weights })),
            motion: merged.motion ?? null,
            avoid: merged.avoid ?? [],
            rules: (merged.rules ?? []).map(describeRule).filter((r) => r !== undefined),
        },
        text: themeGuide(merged, tokens, sourceOf(merged), files).trimEnd(),
    };
}

const SHEET_COLUMNS = 3;
/** Drawn at twice its size in the sheet and halved, so fine lines stay lines. */
const SHEET_SCALE = 2 / 3;

/**
 * `themes sheet <id|path> [--out file]`: one picture of a theme, a frame that shows everything it names and then each
 * of its plates. For a theme of the project's own it is written into `themes/<id>/` with a picture of each plate,
 * where `themes`, `init` and THEME.md look for them.
 */
async function sheet(ctx: Context): Promise<Outcome> {
    const { flags, positionals, cwd } = ctx.inv;
    if (!positionals[1]) throw new CliError('Name the theme: `motionscript themes sheet engraving`.', undefined, 'INVALID_OPTION');
    const { theme, base, merged, dir, own } = findTheme(ctx, positionals[1]);
    compile(theme, { base });
    const root = !own ? undefined : path.basename(dir) === PROJECT_THEMES ? path.dirname(dir) : dir;
    const scratch = root && fs.existsSync(path.join(root, 'public')) ? undefined : fs.mkdtempSync(path.join(os.tmpdir(), 'motionscript-sheet-'));
    const publicDir = path.join(scratch ?? root!, 'public');
    try {
        const have = new Set(Object.values(scanAssets(publicDir, { ffprobe: null }).manifest.font).map((f) => f.fontFamily));
        const wanted = (merged.fonts ?? []).filter((f) => f.source === 'google' && !have.has(f.family)).map((f) => f.family);
        const offline = Boolean(flags['no-install']);
        const { cached, failed } = await cacheFamilies(ctx.env, wanted, { offline });
        if (!offline) for (const { family, reason } of failed) ctx.io.err(`warning: ${family} could not be fetched (${reason}); its fallback stands in.`);
        const opened = await openEngine({ root: scratch ?? root!, mode: 'document', documentPath: null, publicDir }, { software: flags.software, fontCache: cached });
        try {
            const families = new Set(Object.values(opened.assets.manifest.font).map((f) => f.fontFamily));
            const { tokens, fallbacks } = tokensFor(theme, families, { base });
            const added = new Set(scanComponents(scratch ?? root!).map(({ key }) => key));
            const missing = (plate: PlateFiles) => (plate.parts ?? []).filter((part) => !added.has(part.slice(part.indexOf('/') + 1)));
            const all = themeFiles(merged, dir).plates.filter((plate) => plate.document);
            const plates = all.filter((plate) => !missing(plate).length);
            const left = all.filter((plate) => missing(plate).length).map((plate) => ({ id: plate.id, parts: missing(plate) }));
            const scenes = [{ id: 'names', document: specimenDocument(merged, tokens) }, ...plates.map((plate) => ({ id: plate.id, document: { ...(readDocument(plate.document!) as object), theme: tokens } }))];
            const out = path.resolve(cwd, flags.out ?? (own ? path.join(dir, merged.id, 'sheet.png') : path.join('out', 'theme-sheets', `${merged.id}.png`)));
            fs.mkdirSync(path.dirname(out), { recursive: true });
            const frames: Array<{ image: ReturnType<typeof decodePng>; label: string }> = [];
            const pictures: string[] = [];
            for (const scene of scenes) {
                const picture = decodePng(await lastFrame(opened.engine, scene.document, SHEET_SCALE, 'png'));
                frames.push({ image: resizePicture(picture, picture.width >> 1, picture.height >> 1), label: scene.id });
                if (!own || flags.out || scene.id === 'names') continue;
                const file = path.join(path.dirname(out), `${scene.id}.jpg`);
                fs.writeFileSync(file, await lastFrame(opened.engine, scene.document, 0.5, 'jpeg'));
                pictures.push(file);
            }
            const { sheet: image } = composeSheet(frames, SHEET_COLUMNS);
            fs.writeFileSync(out, encodePng(image.data, image.width, image.height));
            return {
                json: { id: merged.id, sheet: out, pictures, scenes: scenes.map((s) => s.id), left, fallbacks },
                text: [`${out}: ${scenes.map((s) => s.id).join(', ')}`, ...pictures, ...left.map(({ id, parts }) => `left out ${id}: it is drawn with ${parts.join(', ')}. \`motionscript add ${parts.join(' ')}\` in the project that holds the theme.`), ...(all.length ? [] : [`${merged.name} has no plates; put a finished scene in themes/${merged.id}/<plate>.json and name it in the theme's "plates".`])].join('\n'),
            };
        } finally {
            await opened.engine.close();
        }
    } finally {
        if (scratch) fs.rmSync(scratch, { recursive: true, force: true });
    }
}

const IMPORTERS = {
    dtcg: fromDtcg,
    figma: fromFigmaVariables,
    'design-system': fromDesignSystem,
} as const;
type ImportFormat = keyof typeof IMPORTERS;

/** `themes import <file> [--from dtcg|figma|design-system] [--name n] [--out path] [--force]`: a `.theme.json` from another format. */
async function importTheme(ctx: Context): Promise<Outcome> {
    const { flags, positionals, cwd } = ctx.inv;
    const input = positionals[1];
    if (!input) throw new CliError('Name the file to import: `motionscript themes import tokens.json`.', undefined, 'INVALID_OPTION');
    const file = path.resolve(cwd, input);
    let json: unknown;
    try {
        json = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (err) {
        throw new CliError(`${input} cannot be read as JSON: ${(err as Error).message}`, 'Name a DTCG tokens file, a Figma variables export or a design-system tokens.json.', 'INVALID_THEME');
    }
    const detected = detectThemeFormat(json);
    const format = (flags.from ?? (detected === 'theme' ? undefined : detected)) as ImportFormat | undefined;
    if (detected === 'theme' && !flags.from) throw new CliError(`${input} is already a theme.`, 'Use it as it is: `init --theme <path>`.', 'INVALID_OPTION');
    if (!format || !(format in IMPORTERS)) {
        throw new CliError(
            flags.from ? `--from must be one of ${Object.keys(IMPORTERS).join(', ')} (got "${flags.from}").` : `${input} is not in a format this reads.`,
            'Pass --from dtcg|figma|design-system.',
            'INVALID_OPTION',
        );
    }
    const name = flags.name;
    let theme: Theme;
    try {
        theme = IMPORTERS[format](json, name ? { name, id: slugId(name) } : {});
    } catch (err) {
        throw new CliError(`${input} could not be read as ${format}: ${(err as Error).message}`, `Check the file, or pass another --from.`, 'INVALID_THEME');
    }
    const out = outPath(flags.out, cwd, `${theme.id}.theme.json`);
    if (fs.existsSync(out) && !flags.force) throw new CliError(`${out} already exists.`, 'Pass --force to replace it, or --out another path.', 'ALREADY_EXISTS');
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, `${JSON.stringify(theme, null, 2)}\n`);
    const issues = checkTheme(theme);
    const errors = issues.filter((i) => i.severity === 'error').length;
    return {
        json: { file: out, from: format, id: theme.id, name: theme.name, colors: theme.colors.length, text: theme.text.length, fonts: (theme.fonts ?? []).length, issues },
        text: [
            `Wrote ${path.relative(cwd, out) || out}: the theme ${theme.name} (${theme.id}) from ${format}, ${theme.colors.length} colours, ${theme.text.length} text styles, ${(theme.fonts ?? []).length} fonts.`,
            ...issues.map((i) => `${i.severity === 'error' ? '✗' : '!'} ${i.path || '(theme)'}: ${i.message}`),
            '',
            'Add usage notes, roles, motion and a guide by hand; then `motionscript init --theme <path>`.',
        ].join('\n'),
        exitCode: errors ? 1 : 0,
    };
}

const EXPORTERS = {
    dtcg: { file: (id: string) => `${id}.dtcg.json`, write: (t: Theme, base: Theme | undefined) => json(toDtcg(t, { base })) },
    figma: { file: (id: string) => `${id}.figma-variables.json`, write: (t: Theme, base: Theme | undefined) => json(toFigmaVariables(t, { base })) },
    'design-system': { file: (id: string) => `${id}.tokens.json`, write: (t: Theme, base: Theme | undefined) => json(toDesignSystem(t, { base })) },
    sheet: { file: (id: string) => `${id}.sheet.html`, write: (t: Theme, base: Theme | undefined) => themeSheet(t, { base }) },
    frame: { file: () => 'frame.md', write: (t: Theme, base: Theme | undefined) => toFrameMd(t, { base }) },
} as const;
const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

/** `themes export <id|path> --to dtcg|figma|design-system|sheet|frame [--out path|-]`. */
async function exportTheme(ctx: Context): Promise<Outcome> {
    const { flags, positionals, cwd } = ctx.inv;
    const target = positionals[1];
    if (!target) throw new CliError('Name the theme to export: `motionscript themes export engraving --to dtcg`.', undefined, 'INVALID_OPTION');
    const to = flags.to as keyof typeof EXPORTERS | undefined;
    if (!to || !(to in EXPORTERS)) throw new CliError(`--to must be one of ${Object.keys(EXPORTERS).join(', ')}${to ? ` (got "${to}")` : ''}.`, undefined, 'INVALID_OPTION');
    const library = loadThemes();
    const { theme, file } = resolveTheme(library, target, cwd);
    const base = baseOf(theme, library, file ? [path.dirname(file)] : []);
    compile(theme, { base });
    const content = EXPORTERS[to].write(theme, base);
    if (flags.out === '-') return { json: { to, content }, text: content.trimEnd() };
    const out = outPath(flags.out, cwd, EXPORTERS[to].file(theme.id));
    if (fs.existsSync(out) && !flags.force) throw new CliError(`${out} already exists.`, 'Pass --force to replace it, or --out another path (`--out -` prints it).', 'ALREADY_EXISTS');
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, content);
    return {
        json: { file: out, to, id: theme.id },
        text: `Wrote ${path.relative(cwd, out) || out}: ${theme.name} as ${to}.`,
    };
}

/** `--out` (a file, or a directory to put `name` in), else `name` in `cwd`. */
function outPath(out: string | undefined, cwd: string, name: string): string {
    if (!out) return path.join(cwd, name);
    const resolved = path.resolve(cwd, out);
    return fs.existsSync(resolved) && fs.statSync(resolved).isDirectory() ? path.join(resolved, name) : resolved;
}
