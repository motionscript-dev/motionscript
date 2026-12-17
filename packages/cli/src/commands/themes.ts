import fs from 'node:fs';
import path from 'node:path';
import {
    checkTheme, detectThemeFormat, fromDesignSystem, fromDtcg, fromFigmaVariables, slugId, themeSheet, toDesignSystem, toDtcg, toFigmaVariables, toFrameMd,
    type Theme,
} from '@motionscript/sdk/theme';
import type { Context } from '../context.js';
import { CliError, type Outcome } from '../output.js';
import { baseOf, compile, loadThemes, matchesTag, readRecent, resolveTheme, themeById } from '../themes.js';

/** `themes [--tag t]`: the library; `themes <id>`: one theme whole; `themes import|export`: other formats. */
export async function themes(ctx: Context): Promise<Outcome> {
    const { flags, positionals } = ctx.inv;
    if (positionals[0] === 'import') return importTheme(ctx);
    if (positionals[0] === 'export') return exportTheme(ctx);
    const library = loadThemes();
    if (positionals[0]) {
        const theme = themeById(library, positionals[0]);
        return { json: theme, text: JSON.stringify(theme, null, 2) };
    }
    const recent = readRecent(ctx.env);
    const listed = library.filter((t) => matchesTag(t, flags.tag)).map((t) => {
        const tokens = compile(t);
        return {
            id: t.id,
            name: t.name,
            description: t.description ?? '',
            tags: t.tags ?? {},
            modes: (t.modes ?? []).map((m) => m.id),
            colors: Object.fromEntries(t.colors.map((c) => [c.id, tokens.colors?.[c.id]])),
            fonts: (t.fonts ?? []).map((f) => f.family),
            entrance: t.motion?.entrance?.kind ?? null,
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
                ...listed.map((t) => `${t.id.padEnd(width)}  ${words(t.tags.energy).join(', ').padEnd(6)}  ${[...words(t.tags.mood), ...words(t.tags.use)].join(', ')}${t.modes.length ? `  [modes: ${t.modes.join(', ')}]` : ''}\n${' '.repeat(width + 2)}${t.description}`),
                '',
                '`motionscript themes <id>` shows one whole; `init --theme <id|auto|path>` (`--mode`) starts a project in it; `still --theme a,b,c` renders a frame in each;',
                '`themes import <file>` reads DTCG, Figma variables or a design-system tokens.json; `themes export <id> --to dtcg|figma|design-system|sheet|frame` writes them.',
            ].join('\n'),
    };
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
        json: { file: out, from: format, id: theme.id, name: theme.name, modes: (theme.modes ?? []).map((m) => m.id), colors: theme.colors.length, text: theme.text.length, fonts: (theme.fonts ?? []).length, issues },
        text: [
            `Wrote ${path.relative(cwd, out) || out}: the theme ${theme.name} (${theme.id}) from ${format}, ${theme.colors.length} colours, ${theme.text.length} text styles, ${(theme.fonts ?? []).length} fonts${theme.modes?.length ? `, modes ${theme.modes.map((m) => m.id).join(', ')}` : ''}.`,
            ...issues.map((i) => `${i.severity === 'error' ? '✗' : '!'} ${i.path || '(theme)'}: ${i.message}`),
            '',
            'Add usage notes, roles, motion and a guide by hand; then `motionscript init --theme <path>`.',
        ].join('\n'),
        exitCode: errors ? 1 : 0,
    };
}

const EXPORTERS = {
    dtcg: { file: (id: string) => `${id}.dtcg.json`, write: (t: Theme, base: Theme | undefined, mode: string | undefined) => json(toDtcg(t, { base, mode })) },
    figma: { file: (id: string) => `${id}.figma-variables.json`, write: (t: Theme, base: Theme | undefined) => json(toFigmaVariables(t, { base })) },
    'design-system': { file: (id: string) => `${id}.tokens.json`, write: (t: Theme, base: Theme | undefined) => json(toDesignSystem(t, { base })) },
    sheet: { file: (id: string) => `${id}.sheet.html`, write: (t: Theme, base: Theme | undefined, mode: string | undefined) => themeSheet(t, { base, mode }) },
    frame: { file: () => 'frame.md', write: (t: Theme, base: Theme | undefined) => toFrameMd(t, { base }) },
} as const;
const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

/** `themes export <id|path> --to dtcg|figma|design-system|sheet|frame [--mode m] [--out path|-]`. */
async function exportTheme(ctx: Context): Promise<Outcome> {
    const { flags, positionals, cwd } = ctx.inv;
    const target = positionals[1];
    if (!target) throw new CliError('Name the theme to export: `motionscript themes export graphite --to dtcg`.', undefined, 'INVALID_OPTION');
    const to = flags.to as keyof typeof EXPORTERS | undefined;
    if (!to || !(to in EXPORTERS)) throw new CliError(`--to must be one of ${Object.keys(EXPORTERS).join(', ')}${to ? ` (got "${to}")` : ''}.`, undefined, 'INVALID_OPTION');
    const library = loadThemes();
    const { theme, file } = resolveTheme(library, target, cwd);
    const base = baseOf(theme, library, file ? [path.dirname(file)] : []);
    compile(theme, { base, mode: flags.mode });
    const content = EXPORTERS[to].write(theme, base, flags.mode);
    if (flags.out === '-') return { json: { to, content }, text: content.trimEnd() };
    const out = outPath(flags.out, cwd, EXPORTERS[to].file(theme.id));
    if (fs.existsSync(out) && !flags.force) throw new CliError(`${out} already exists.`, 'Pass --force to replace it, or --out another path (`--out -` prints it).', 'ALREADY_EXISTS');
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, content);
    return {
        json: { file: out, to, id: theme.id, ...(flags.mode && { mode: flags.mode }) },
        text: `Wrote ${path.relative(cwd, out) || out}: ${theme.name} as ${to}${flags.mode ? ` in the ${flags.mode} mode` : ''}.`,
    };
}

/** `--out` (a file, or a directory to put `name` in), else `name` in `cwd`. */
function outPath(out: string | undefined, cwd: string, name: string): string {
    if (!out) return path.join(cwd, name);
    const resolved = path.resolve(cwd, out);
    return fs.existsSync(resolved) && fs.statSync(resolved).isDirectory() ? path.join(resolved, name) : resolved;
}
