import fs from 'node:fs';
import path from 'node:path';
import { compileTheme, describeRule, isAssetUrl, mergeTheme, themeAssetFiles, ThemeError, type Theme, type ThemePlate, type ThemeSource, type ThemeTokens } from '@motionscript/sdk/theme';
import { partsNamedIn } from './kit-parts.js';
import { CliError } from './output.js';
import { motionscriptHome, THEMES_DIR } from './paths.js';

/** The colour and text-style ids every built-in theme has, so a document written against them takes any of them. */
export const COLOR_TOKENS = ['background', 'surface', 'ink', 'muted', 'primary', 'secondary', 'accent', 'rule'] as const;
export const TEXT_STYLES = ['title', 'heading', 'body', 'label', 'figure'] as const;
export const ENTRANCES = ['rise', 'pop', 'slide', 'fade', 'draw', 'type', 'wipe', 'drift', 'settle'] as const;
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
        const theme = JSON.parse(text) as Theme;
        const finishes = theme.finishes?.map((finish) => inlineFinish(finish, path.dirname(file)));
        return finishes ? { ...theme, finishes } : theme;
    } catch (err) {
        if (err instanceof CliError) throw err;
        throw new CliError(`${path.basename(file)} is not JSON: ${(err as Error).message}`, 'Fix the JSON syntax.', 'INVALID_THEME');
    }
}

type Finish = NonNullable<Theme['finishes']>[number];

/** A finish that names its WGSL by `file`, a path beside the theme, with that file as its `source`. */
function inlineFinish(finish: Finish & { file?: string }, dir: string): Finish {
    if (finish.source || typeof finish.file !== 'string') return finish;
    const { file, ...rest } = finish;
    try {
        return { ...rest, source: fs.readFileSync(path.resolve(dir, file), 'utf8').trim() };
    } catch {
        throw new CliError(`The finish "${finish.id}" names ${file}, which is not beside the theme file.`, 'Write its WGSL there, or put it in the finish as `source`.', 'INVALID_THEME');
    }
}

/** The built-in themes, in the order the sdk lists them. */
export function loadThemes(dir = THEMES_DIR): Theme[] {
    const ids = JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8')) as string[];
    return ids.map((id) => readThemeFile(path.join(dir, `${id}${SUFFIX}`)));
}

export interface PlateFiles extends ThemePlate {
    /** The plate's document, when there is one beside the theme. */
    document?: string;
    /** A picture of its last frame. */
    picture?: string;
    /** The parts of our Library kits it is drawn with, `charts/barChart`, which a project adds before it uses the plate. */
    parts?: string[];
}

const PICTURE = /\.(jpe?g|png|webp)$/i;

function pictureOf(dir: string, name: string): string | undefined {
    if (!fs.existsSync(dir)) return undefined;
    const file = fs.readdirSync(dir).find((f) => PICTURE.test(f) && path.parse(f).name === name);
    return file && path.join(dir, file);
}

/** What stands beside a theme file, in `<dir>/<id>/`: its picture sheet, and each plate's document and picture. */
export function themeFiles(theme: Theme, dir: string): { sheet?: string; plates: PlateFiles[] } {
    const folder = path.join(dir, theme.id);
    const plates = (theme.plates ?? []).map((plate) => {
        const document = path.join(folder, `${plate.id}.json`);
        const picture = pictureOf(folder, plate.id);
        const parts = fs.existsSync(document) ? partsNamedIn(fs.readFileSync(document, 'utf8')) : [];
        return { ...plate, ...(fs.existsSync(document) && { document }), ...(picture && { picture }), ...(parts.length && { parts }) };
    });
    const sheet = pictureOf(folder, 'sheet');
    return { ...(sheet && { sheet }), plates };
}

/** Copies a theme's sheet, plates and their pictures into the project's `themes/<id>/`; the files written, relative to `root`. */
export function copyThemeFiles(theme: Theme, fromDir: string, root: string): string[] {
    const { sheet, plates } = themeFiles(theme, fromDir);
    const into = path.join(root, PROJECT_THEMES, theme.id);
    if (path.resolve(fromDir, theme.id) === into) return [];
    return [sheet, ...plates.flatMap((p) => [p.document, p.picture])].filter((f): f is string => f !== undefined).map((file) => {
        fs.mkdirSync(into, { recursive: true });
        fs.copyFileSync(file, path.join(into, path.basename(file)));
        return path.join(PROJECT_THEMES, theme.id, path.basename(file));
    });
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
export function compile(theme: Theme, options: { base?: Theme } = {}): ThemeTokens {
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
export function tokensFor(theme: Theme, available: ReadonlySet<string>, options: { base?: Theme } = {}): { tokens: ThemeTokens; fallbacks: Array<{ family: string; used: string }> } {
    const tokens = compile(theme, options);
    const fonts = (options.base ? mergeTheme(options.base, theme) : theme).fonts ?? [];
    const swap = new Map(fonts.filter((f) => f.fallback && !available.has(f.family)).map((f) => [f.family, f.fallback!]));
    const typography = Object.fromEntries(Object.entries(tokens.typography ?? {}).map(([name, preset]) => (
        [name, preset.fontFamily && swap.has(preset.fontFamily) ? { ...preset, fontFamily: swap.get(preset.fontFamily)! } : preset]
    )));
    return { tokens: { ...tokens, typography }, fallbacks: [...swap].map(([family, used]) => ({ family, used })) };
}

/** What `themeSource` records for `theme`. */
export function sourceOf(theme: Theme): ThemeSource {
    return { id: theme.id, ...(theme.revision !== undefined && { revision: theme.revision }) };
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
 * A document that names its theme but does not carry it, as a plate does, with the theme compiled in. Any other
 * document as it is.
 */
export function withSourceTheme(document: unknown, projectRoot: string, available: ReadonlySet<string>): unknown {
    const doc = document as { theme?: unknown; themeSource?: { id?: unknown } } | undefined;
    if (doc?.theme !== undefined || typeof doc?.themeSource?.id !== 'string') return document;
    const found = sourceTheme(projectRoot, doc.themeSource.id);
    return found ? { ...doc, theme: tokensFor(found.theme, available, { base: found.base }).tokens } : document;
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

/**
 * Where `init` puts a theme's file asset in `public/` (and so the path a document names it by):
 * `themes/<theme id>/<src>`, `src` taken relative to the theme file with any leading `./` and `../` dropped.
 */
export function assetPublicPath(themeId: string, src: string): string {
    const rest = src.replace(/\\/g, '/').split('/').filter((part) => part !== '' && part !== '.' && part !== '..').join('/');
    return `themes/${themeId}/${rest}`;
}

/**
 * Copies `theme`'s file assets into `publicDir` from beside the file each came from (`dirOf(assetId)`: the theme's,
 * or its base's); each one whose file is not there is listed as missing.
 */
export function copyThemeAssets(theme: Theme, dirOf: (assetId: string) => string, publicDir: string): Array<{ id: string; src: string; path: string; missing: boolean }> {
    return themeAssetFiles(theme).filter((f) => !isAssetUrl(f.src)).map((f) => {
        const from = path.resolve(dirOf(f.asset.id), f.src);
        const to = assetPublicPath(theme.id, f.src);
        const missing = !fs.existsSync(from);
        if (!missing) {
            fs.mkdirSync(path.dirname(path.join(publicDir, to)), { recursive: true });
            fs.copyFileSync(from, path.join(publicDir, to));
        }
        return { id: f.asset.id, src: f.src, path: to, missing };
    });
}

const cell = (value: unknown) => (value === undefined || value === '' ? '' : String(value).replace(/\|/g, '\\|').replace(/\n/g, ' '));

/**
 * `THEME.md`: the theme as an agent or a person writing the document reads it first: its guide, its plates, every
 * style, finish, colour and text style with what it is for, fonts, roles, motion, what to avoid and the rules `check`
 * will apply. Generated from the merged theme; `tokens` gives each colour's compiled value, `files` where the
 * plates and pictures are, as paths to print.
 */
export function themeGuide(theme: Theme, tokens: ThemeTokens, source: ThemeSource, files: { sheet?: string; plates: PlateFiles[] } = { plates: theme.plates ?? [] }): string {
    const lines: string[] = [];
    const add = (...more: string[]) => lines.push(...more);
    add(`# ${theme.name}`, '');
    add(`Theme \`${theme.id}\`${source.revision !== undefined ? `, revision ${source.revision}` : ''}. Generated; the document's \`theme\` holds the compiled colours, text styles, finishes and styles, and \`themeSource\` names this theme.`, '');
    if (theme.description) add(theme.description, '');
    if (files.sheet) add(`Look at \`${files.sheet}\` before writing anything: every scene of the video should pass for one of those.`, '');
    add('Name the theme\'s entries rather than writing values: `"variant": "shape"` on a shape, a stage, a solid or a chart, `"variant": "title"` on a text, `"fill": "accent"` (`"accent/50"` for half its alpha). What a style gives, leave to it: a corner, a shadow, a light or a colour written by hand stays put when the theme changes.', '');
    // The guide's own headings sit one level under this file's "## Guide".
    if (theme.guide) add('## Guide', '', theme.guide.trim().replace(/^(#{1,5}) /gm, '#$1 '), '');

    if (files.plates.length) {
        add('## Plates', '', 'Finished scenes in this theme, each a whole project document. Find the one closest to the scene you need, copy its nodes and commands, and change the subject.', '');
        add('| plate | what it is | document | picture |', '| --- | --- | --- | --- |');
        for (const plate of files.plates) add(`| \`${plate.id}\` | ${cell(plate.usage ?? plate.name)} | ${plate.document ? `\`${plate.document}\`` : ''} | ${plate.picture ? `\`${plate.picture}\`` : ''} |`);
        add('');
        const drawn = files.plates.filter((plate) => plate.parts);
        if (drawn.length) {
            add('Some are drawn with parts of our Library kits. Add those before you copy from one:', '');
            for (const plate of drawn) add(`- \`${plate.id}\`: \`motionscript add ${plate.parts!.join(' ')}\``);
            add('');
        }
    }

    if (theme.styles?.length) {
        const types = new Map<string, string[]>();
        for (const [type, style] of Object.entries(theme.components ?? {})) types.set(style, [...(types.get(style) ?? []), type]);
        add('## Styles', '', 'A node takes one with `"variant": "<id>"`: its fill, line, corners, finish, lens and lights come with it. `null` says a node is meant to have none.', '');
        add('| variant | usage | for |', '| --- | --- | --- |');
        for (const style of theme.styles) add(`| \`${style.id}\` | ${cell(style.usage)} | ${(types.get(style.id) ?? []).join(', ')} |`);
        add('');
    }
    if (theme.finishes?.length) {
        add('## Finishes', '', 'How a surface is drawn, flat or solid. The styles already carry them; `"finish": "<id>"` puts one on a node a style does not reach, `{ "name": "<id>", "strength": 0.5 }` turns it down, `null` takes it off.', '');
        for (const finish of theme.finishes) add(`- \`${finish.id}\`: ${cell(finish.usage ?? finish.name)}`);
        add('');
    }

    add('## Colours', '', '| id | value | usage |', '| --- | --- | --- |');
    for (const color of theme.colors) {
        const raw = /^\{.+\}$/.test(color.value.trim()) ? `${color.value} = ` : '';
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
        add('## Assets', '', `The theme's files, copied into \`public/\` by \`init\`: name them by the path given, as any file in \`public/\`.`, '');
        add('| id | kind | role | file | usage |', '| --- | --- | --- | --- | --- |');
        const rolesOf = (id: string) => Object.entries(theme.roles ?? {}).filter(([, v]) => (Array.isArray(v) ? v : [v]).includes(id)).map(([role]) => role);
        for (const asset of theme.assets) {
            const files = themeAssetFiles({ assets: [asset] }).map((f) => (isAssetUrl(f.src) ? f.src : `\`${assetPublicPath(theme.id, f.src)}\``));
            add(`| \`${asset.id}\` | ${asset.kind} | ${rolesOf(asset.id).join(', ')} | ${files.join('<br>')} | ${cell(asset.usage)} |`);
        }
        add('');
    }
    if (theme.avoid?.length) {
        add('## Avoid', '');
        for (const item of theme.avoid) add(`- ${item}`);
        add('');
    }
    const rules = (theme.rules ?? []).map(describeRule).filter((r): r is string => r !== undefined);
    if (rules.length) {
        add('## Rules', '', '`motionscript check` warns when the document breaks one, with a fix; none of them blocks a render.', '');
        for (const rule of rules) add(`- ${rule}`);
        add('');
    }
    return `${lines.join('\n').trimEnd()}\n`;
}
