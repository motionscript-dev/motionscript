import fs from 'node:fs';
import path from 'node:path';
import { compileTheme, mergeTheme, ThemeError, type Theme, type ThemeSource, type ThemeTokens } from '@motionscript/sdk/theme';
import { CliError } from './output.js';
import { motionscriptHome, THEMES_DIR } from './paths.js';

/** The colour and text-style ids every built-in theme has, so a document written against them takes any of them. */
export const COLOR_TOKENS = ['background', 'surface', 'ink', 'muted', 'primary', 'secondary', 'accent', 'rule'] as const;
export const TEXT_STYLES = ['title', 'heading', 'body', 'label', 'figure'] as const;
export const ENTRANCES = ['rise', 'pop', 'slide', 'fade', 'draw', 'type'] as const;
export const ENERGIES = ['calm', 'steady', 'punchy'] as const;

/** Where a project keeps a theme of its own (`init --theme <path>` copies it there): `themes/<id>.theme.json`. */
export const PROJECT_THEMES = 'themes';
const SUFFIX = '.theme.json';

export function readThemeFile(file: string): Theme {
    let text: string;
    try {
        text = fs.readFileSync(file, 'utf8');
    } catch (err) {
        throw new CliError(`${file} cannot be read: ${(err as Error).message}`, 'Name a `.theme.json` file, or a theme id from `motionscript themes`.', 'UNKNOWN_THEME');
    }
    try {
        return JSON.parse(text) as Theme;
    } catch (err) {
        throw new CliError(`${path.basename(file)} is not JSON: ${(err as Error).message}`, 'Fix the JSON syntax.', 'INVALID_THEME');
    }
}

function readDir(dir: string): Theme[] {
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir).filter((file) => file.endsWith(SUFFIX)).sort().map((file) => readThemeFile(path.join(dir, file)));
}

/** The built-in themes, one `<id>.theme.json` each. */
export function loadThemes(dir = THEMES_DIR): Theme[] {
    return readDir(dir);
}

export function themeById(themes: readonly Theme[], id: string): Theme {
    const theme = themes.find((t) => t.id === id.trim().toLowerCase());
    if (!theme) throw new CliError(`No theme "${id}".`, `\`motionscript themes\` lists them: ${themes.map((t) => t.id).join(', ')}. A path to a .theme.json works too.`, 'UNKNOWN_THEME');
    return theme;
}

/** A theme id from the library, or a path to a `.theme.json` (relative to `cwd`). */
export function resolveTheme(library: readonly Theme[], value: string, cwd: string): { theme: Theme; file?: string } {
    const trimmed = value.trim();
    if (trimmed.endsWith('.json') || trimmed.includes('/') || trimmed.includes(path.sep)) {
        const file = path.resolve(cwd, trimmed);
        return { theme: readThemeFile(file), file };
    }
    return { theme: themeById(library, trimmed) };
}

/**
 * The theme `theme.extends` names: a `<id>.theme.json` beside it (in `dirs`), else a built-in. `undefined` when it
 * extends nothing.
 */
export function baseOf(theme: Theme, library: readonly Theme[], dirs: readonly string[] = []): Theme | undefined {
    if (theme.extends === undefined) return undefined;
    for (const dir of dirs) {
        const file = path.join(dir, `${theme.extends}${SUFFIX}`);
        if (fs.existsSync(file)) return readThemeFile(file);
    }
    const builtIn = library.find((t) => t.id === theme.extends);
    if (!builtIn) throw new CliError(`The theme "${theme.id}" extends "${theme.extends}", which is neither beside it nor built in.`, '`motionscript themes` lists the built-in ones.', 'UNKNOWN_THEME');
    return builtIn;
}

const tagWords = (theme: Theme): string[] => Object.values(theme.tags ?? {}).flatMap((v) => (Array.isArray(v) ? v : [v]));

/** A mood, an energy or a use, as `themes --tag` and `init --theme auto --tag` take it. */
export function matchesTag(theme: Theme, tag: string | undefined): boolean {
    if (!tag) return true;
    return tagWords(theme).includes(tag.trim().toLowerCase());
}

interface Recent {
    picks: Array<{ id: string; at: string }>;
}

function recentFile(env: NodeJS.ProcessEnv): string {
    return path.join(motionscriptHome(env), 'themes-recent.json');
}

/** Newest first. */
export function readRecent(env: NodeJS.ProcessEnv): Recent['picks'] {
    try {
        const recent = JSON.parse(fs.readFileSync(recentFile(env), 'utf8')) as Partial<Recent>;
        return Array.isArray(recent.picks) ? recent.picks : [];
    } catch {
        return [];
    }
}

export function recordPick(env: NodeJS.ProcessEnv, id: string): void {
    const file = recentFile(env);
    const picks = [{ id, at: new Date().toISOString() }, ...readRecent(env).filter((p) => p.id !== id)].slice(0, 100);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify({ picks }, null, 2)}\n`);
}

/**
 * The least recently used theme among those matching `tag`, so runs in a row never repeat a look while another is
 * left. Ties (themes never used) are broken at random, so two machines do not start from the same one.
 */
export function pickAuto(themes: readonly Theme[], recent: Recent['picks'], tag?: string, random: () => number = Math.random): Theme {
    const candidates = themes.filter((t) => matchesTag(t, tag));
    if (candidates.length === 0) {
        const tags = [...new Set(themes.flatMap(tagWords))].sort();
        throw new CliError(`No theme is tagged "${tag}".`, `Tags: ${tags.join(', ')}.`, 'UNKNOWN_THEME');
    }
    const age = (t: Theme) => {
        const i = recent.findIndex((p) => p.id === t.id);
        return i === -1 ? Infinity : i;
    };
    const oldest = Math.max(...candidates.map(age));
    const pool = candidates.filter((t) => age(t) === oldest);
    return pool[Math.min(pool.length - 1, Math.floor(random() * pool.length))];
}

/** `theme` compiled, or a CliError naming every problem. */
export function compile(theme: Theme, options: { base?: Theme; mode?: string } = {}): ThemeTokens {
    try {
        return compileTheme(theme, options);
    } catch (err) {
        if (err instanceof ThemeError) throw new CliError(err.message, 'Fix the theme file; `motionscript check` in a project lists the problems too.', 'INVALID_THEME');
        throw err;
    }
}

/**
 * `theme` compiled, with each family `available` lacks set in its font's `fallback` instead (the built-in themes
 * fall back to the bundled Inter and JetBrains Mono).
 */
export function tokensFor(theme: Theme, available: ReadonlySet<string>, options: { base?: Theme; mode?: string } = {}): { tokens: ThemeTokens; fallbacks: Array<{ family: string; used: string }> } {
    const tokens = compile(theme, options);
    const fonts = (options.base ? mergeTheme(options.base, theme) : theme).fonts ?? [];
    const swap = new Map(fonts.filter((f) => f.fallback && !available.has(f.family)).map((f) => [f.family, f.fallback!]));
    const typography = Object.fromEntries(Object.entries(tokens.typography ?? {}).map(([name, preset]) => (
        [name, preset.fontFamily && swap.has(preset.fontFamily) ? { ...preset, fontFamily: swap.get(preset.fontFamily)! } : preset]
    )));
    return { tokens: { colors: tokens.colors, typography }, fallbacks: [...swap].map(([family, used]) => ({ family, used })) };
}

/** What `themeSource` records for `theme` compiled in `mode`. */
export function sourceOf(theme: Theme, mode: string | undefined): ThemeSource {
    const picked = mode ?? (theme.modes ?? [])[0]?.id;
    return { id: theme.id, ...(theme.revision !== undefined && { revision: theme.revision }), ...(picked !== undefined && { mode: picked }) };
}

/**
 * `document` with `tokens` as `theme` on the project and on every clip that carries one of its own, so the theme
 * wins everywhere, and `source` beside the project's.
 */
export function withTheme(document: unknown, tokens: ThemeTokens, source?: ThemeSource): unknown {
    const doc = document as { kind?: string; theme?: unknown; tracks?: Array<{ clip?: { theme?: unknown } }> };
    const sourced = source ? { themeSource: source } : {};
    if (doc?.kind !== 'project') return { ...doc, theme: tokens, ...sourced };
    return {
        ...doc,
        theme: tokens,
        ...sourced,
        tracks: (doc.tracks ?? []).map((track) => (track.clip?.theme ? { ...track, clip: { ...track.clip, theme: tokens } } : track)),
    };
}

/**
 * The theme a document's `themeSource` names, with the base it extends: the project's `themes/<id>.theme.json`
 * first, else a built-in. `undefined` when neither has it.
 */
export function sourceTheme(projectRoot: string, id: string, library: readonly Theme[] = loadThemes()): { theme: Theme; base?: Theme; file?: string } | undefined {
    const dir = path.join(projectRoot, PROJECT_THEMES);
    const file = path.join(dir, `${id}${SUFFIX}`);
    const theme = fs.existsSync(file) ? readThemeFile(file) : library.find((t) => t.id === id);
    if (!theme) return undefined;
    return { theme, base: baseOf(theme, library, [dir]), ...(fs.existsSync(file) && { file }) };
}

const RULE_TEXT: { [K in NonNullable<Theme['rules']>[number]['kind']]: (rule: Extract<NonNullable<Theme['rules']>[number], { kind: K }>) => string } = {
    maxPerFrame: (r) => `At most ${r.max} visible ${r.max === 1 ? 'node paints' : 'nodes paint'} with \`${r.color}\` in any frame.`,
    onlyFonts: () => 'Every text is set in one of the fonts above.',
    noRawColors: (r) => `Every paint names a theme colour, never a literal${r.tolerance !== undefined ? ` (a literal within ${r.tolerance} of one is reported with it as the fix)` : ''}.`,
    contrast: (r) => `Text in ${r.text.map((t) => `\`${t}\``).join(', ')} reaches a contrast of ${r.min}:1 against its ground.`,
    safeArea: (r) => `Text and the accent stay ${Math.round(r.inset * 100)}% of the frame inside its edges.`,
    textLength: (r) => `A \`${r.style}\` text has at most ${r.maxWords} words.`,
};

const cell = (value: unknown) => (value === undefined || value === '' ? '' : String(value).replace(/\|/g, '\\|').replace(/\n/g, ' '));

/**
 * `THEME.md`: the theme as an agent or a person writing the document reads it first: its guide, every colour and
 * text style with what it is for, fonts, roles, motion, what to avoid and the rules `check` will apply. Generated
 * from the merged theme; `tokens` gives each colour's value in the mode the document was compiled in.
 */
export function themeGuide(theme: Theme, tokens: ThemeTokens, source: ThemeSource): string {
    const lines: string[] = [];
    const add = (...more: string[]) => lines.push(...more);
    add(`# ${theme.name}`, '');
    add(`Theme \`${theme.id}\`${source.revision !== undefined ? `, revision ${source.revision}` : ''}${source.mode ? `, mode \`${source.mode}\`` : ''}. Generated by \`motionscript init --theme\`; the document's \`theme\` holds the compiled colours and text styles, and \`themeSource\` names this theme.`, '');
    if (theme.description) add(theme.description, '');
    add('Name the theme\'s entries rather than writing values: `"fill": "accent"` (`"accent/50"` for half its alpha) and `"variant": "title"` on a text. A literal colour stays put when the theme changes.', '');
    if (theme.guide) add('## Guide', '', theme.guide.trim(), '');

    add('## Colours', '', '| id | value | usage |', '| --- | --- | --- |');
    for (const color of theme.colors) {
        const raw = typeof color.value === 'string' && /^\{.+\}$/.test(color.value.trim()) ? `${color.value} = ` : '';
        add(`| \`${color.id}\` | ${raw}${cell(tokens.colors?.[color.id] as string)} | ${cell(color.usage)} |`);
    }
    const series = theme.roles?.series ?? [];
    if (series.length) add('', `\`series-1\` to \`series-${series.length}\` are ${series.map((s) => `\`${s}\``).join(', ')}, for data series in order.`);
    add('');

    const families = new Map((theme.fonts ?? []).map((f) => [f.id, f.family]));
    add('## Text styles', '', 'A text takes one with `"variant": "<id>"`. Every text starts from `default`' + (theme.roles?.text ? ` (\`${theme.roles.text}\`)` : '') + '.', '');
    add('| variant | font | size | weight | colour | usage |', '| --- | --- | --- | --- | --- | --- |');
    for (const style of theme.text) {
        add(`| \`${style.id}\` | ${cell(families.get(style.font) ?? style.font)} | ${cell(style.fontSize)} | ${cell(style.fontWeight)} | ${style.color ? `\`${style.color}\`` : ''} | ${cell(style.usage)} |`);
    }
    add('');

    if (theme.fonts?.length) {
        add('## Fonts', '', '| id | family | weights | fallback | usage |', '| --- | --- | --- | --- | --- |');
        const set = new Set(Object.values(tokens.typography ?? {}).map((p) => p.fontFamily));
        const inText = new Set(theme.text.map((t) => t.font));
        for (const font of theme.fonts) {
            const note = !inText.has(font.id) || set.has(font.family) || !font.fallback ? '' : ` (set in ${font.fallback} until \`motionscript fonts add "${font.family}"\`)`;
            add(`| \`${font.id}\` | ${cell(font.family)}${note} | ${cell(font.weights.join(', '))}${font.italics ? ', italics' : ''} | ${cell(font.fallback)} | ${cell(font.usage)} |`);
        }
        add('');
    }

    const roles = Object.entries(theme.roles ?? {}).filter(([, v]) => v !== undefined);
    if (roles.length) {
        add('## Roles', '');
        for (const [role, value] of roles) add(`- ${role}: ${(Array.isArray(value) ? value : [value]).map((v) => `\`${v}\``).join(', ')}`);
        add('');
    }

    if (theme.motion) {
        const { entrance, stagger, eases, overshoot } = theme.motion;
        add('## Motion', '');
        if (entrance) add(`- Entrance: \`${entrance.kind}\` over ${entrance.seconds} s.`);
        if (stagger !== undefined) add(`- Stagger: ${stagger} s between siblings.`);
        for (const [name, ease] of Object.entries(eases ?? {})) add(`- ${name[0].toUpperCase()}${name.slice(1)} ease: \`${JSON.stringify(ease)}\``);
        if (overshoot !== undefined) add(`- Overshoot: ${overshoot}${overshoot <= 1 ? ' (settles without passing the mark)' : ''}.`);
        add('');
    }

    if (theme.assets?.length) {
        add('## Assets', '');
        for (const asset of theme.assets) add(`- \`${asset.id}\` (${asset.kind}): ${asset.src}${asset.usage ? `. ${asset.usage}` : ''}`);
        add('');
    }
    if (theme.avoid?.length) {
        add('## Avoid', '');
        for (const item of theme.avoid) add(`- ${item}`);
        add('');
    }
    const rules = (theme.rules ?? []).filter((r) => r.kind in RULE_TEXT);
    if (rules.length) {
        add('## Rules', '', 'Checks a tool may warn on; none of them blocks a render.', '');
        for (const rule of rules) add(`- ${(RULE_TEXT[rule.kind] as (r: typeof rule) => string)(rule)}`);
        add('');
    }
    return `${lines.join('\n').trimEnd()}\n`;
}
