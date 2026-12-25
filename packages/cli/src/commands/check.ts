import path from 'node:path';
import { alignmentOps } from '@motionscript/core';
import { checkTheme, isAssetUrl, themeAssetFiles, type Theme } from '@motionscript/sdk/theme';
import fs from 'node:fs';
import type { MotionScriptServerEngine, ServerNodeType } from '@motionscript/server';
import { componentIssues, type ScannedComponent } from '../components.js';
import type { Context } from '../context.js';
import { findBioFile } from '../bio-data.js';
import { geoDataDirs, tileSets } from '../geo-data.js';
import { layoutIssues, sampleLayout, type LayoutSample } from '../layout-lint.js';
import { motionIssues } from '../motion.js';
import { MEDIA_EXTENSIONS, type ScannedAssets } from '../manifest.js';
import { CliError, type Outcome } from '../output.js';
import { withEngine, type EngineSession } from '../session.js';
import { assetPublicPath, sourceTheme } from '../themes.js';
import { themeRuleIssues } from '../theme-rules.js';

export interface CheckIssue {
    severity: 'error' | 'warning';
    path: string;
    message: string;
    fix?: string;
}

export interface CheckResult {
    ok: boolean;
    errors: number;
    warnings: number;
    issues: CheckIssue[];
}

/**
 * Everything `check` reports, for `still`, `render` and `open` to refuse a document on. `layout` also measures
 * where nodes land (warnings only, so the commands that only refuse on errors leave it off); `motion` renders the
 * timeline small to find holds the commands hide.
 */
export async function checkDocument(session: EngineSession, options: { layout?: boolean; motion?: boolean } = {}): Promise<CheckResult> {
    const { engine, document, opened } = session;
    const issues: CheckIssue[] = [...opened.components.issues];
    const validation = await engine.validate(document);
    for (const issue of validation.issues) issues.push({ severity: 'error', ...issue, ...fixFor(issue.message) });
    const themed = document !== undefined ? documentTheme(document, session.project.root) : { issues: [] };
    const rules = new Set((themed.found ? [...(themed.found.base?.rules ?? []), ...(themed.found.theme.rules ?? [])] : []).map((r) => r?.kind));
    if (document !== undefined && validation.issues.every((i) => i.path !== '')) {
        const clips = clipsOf(document);
        issues.push(...commandWarnings(clips));
        issues.push(...assetIssues(clips, opened.assets));
        issues.push(...await fontIssues(clips, opened.assets, engine));
        issues.push(...geoIssues(clips, session.project.publicDir));
        issues.push(...(await bioIssues(clips, session.project.publicDir)));
        issues.push(...pathIssues(clips));
        issues.push(...await alignmentIssues(clips, engine));
        // A theme with a noRawColors rule reports literals itself, naming the colour each one matches.
        if (!rules.has('noRawColors')) issues.push(...hexIssues(document, clips));
        issues.push(...themed.issues);
        if (themed.found) issues.push(...themeAssetIssues(themed.found.theme, themed.found.base, session.project.publicDir));
        issues.push(...await componentIssues(opened.components, engine, new Set(clips.flatMap((c) => c.nodes.map((n) => n.type ?? '')))));
    }
    const leftOut = document !== undefined && issues.every((i) => i.severity !== 'error') ? await leftOutIssues(engine, document) : [];
    issues.push(...leftOut);
    let sample: LayoutSample | undefined;
    if (options.layout && document !== undefined && issues.every((i) => i.severity !== 'error')) {
        try {
            sample = await sampleLayout(engine, document);
            const missing = drawnAssetIssues(sample, opened.assets, opened.components.found);
            const drawn = layoutIssues(sample, { safeArea: !rules.has('safeArea'), missing: new Set(missing.keys()) });
            // What a material hasn't is told by the document and again by the frame.
            issues.push(...missing.values(), ...drawn.filter((d) => !leftOut.some((l) => l.path === d.path && l.message.includes(d.message.replace(/^At [^:]*: /, '')))));
        } catch (err) {
            issues.push({ severity: 'warning', path: '', message: `The layout could not be measured: ${(err as Error).message}`, fix: 'Run `motionscript still` to see the error, or pass --no-layout.' });
        }
    }
    if (themed.found && rules.size > 0 && document !== undefined && issues.every((i) => i.severity !== 'error')) {
        const styled = rules.has('namedStyles') ? await styledTypes(document, engine) : undefined;
        issues.push(...await unreachedStyles(clipsOf(document), new Set(opened.components.keys.values()), themed.found, engine));
        issues.push(...themeRuleIssues(document, themed.found.theme, themed.found.base, sample, styled));
    }
    if (options.motion && document !== undefined && issues.every((i) => i.severity !== 'error')) {
        try {
            issues.push(...await motionIssues(engine, document));
        } catch (err) {
            issues.push({ severity: 'warning', path: '', message: `The motion could not be measured: ${(err as Error).message}`, fix: 'Run `motionscript still` to see the error.' });
        }
    }
    for (const skipped of opened.assets.skipped) {
        issues.push({ severity: 'warning', path: `public/${skipped.file}`, message: `Not declared to the engine: ${skipped.reason}.` });
    }
    const errors = issues.filter((i) => i.severity === 'error').length;
    return { ok: errors === 0, errors, warnings: issues.length - errors, issues };
}

export async function check(ctx: Context): Promise<Outcome> {
    return withEngine(ctx, async (session) => {
        const result = await checkDocument(session, { layout: !ctx.inv.flags['no-layout'], motion: Boolean(ctx.inv.flags.motion) });
        const name = session.project.documentPath ? path.relative(ctx.inv.cwd, session.project.documentPath) || session.project.documentPath : 'the project entry';
        return {
            json: { document: session.project.documentPath, ...result },
            text: formatCheck(name, result),
            exitCode: result.ok ? 0 : 1,
        };
    });
}

export function formatCheck(name: string, result: CheckResult): string {
    if (result.issues.length === 0) return `${name}: no problems.`;
    const lines = [`${name}: ${result.errors} error(s), ${result.warnings} warning(s)`];
    for (const issue of result.issues) {
        lines.push(`${issue.severity === 'error' ? '✗' : '!'} ${issue.path || '(document)'}: ${issue.message}`);
        if (issue.fix) lines.push(`    fix: ${issue.fix}`);
    }
    return lines.join('\n');
}

function fixFor(message: string): { fix?: string } {
    if (/node type .* not registered|unknown node type/i.test(message)) return { fix: '`motionscript nodes` lists every type this project can name. A component is found in components/ beside the document.' };
    if (message === 'commands must be an array.') return { fix: 'Add `"commands": []`; a clip where nothing moves can be a `still` instead.' };
    if (/command/i.test(message) && /not registered|unknown|does not take|cannot/i.test(message)) return { fix: '`motionscript nodes <type>` lists the commands a type takes and their arguments.' };
    return {};
}

interface Clip {
    /** `tracks[2].clip`, or `` for a lone clip. */
    at: string;
    nodes: Array<{ id?: string; type?: string; props?: Record<string, unknown> }>;
    commands: Array<{ id?: string; type?: string; targetId?: string; args?: Record<string, unknown> }>;
}

function clipsOf(document: unknown): Clip[] {
    const doc = document as { kind?: string; tracks?: Array<{ clip?: unknown }> } & Partial<Clip>;
    const asClip = (value: unknown, at: string): Clip | null => {
        const clip = value as Partial<Clip> | undefined;
        if (!clip || !Array.isArray(clip.nodes)) return null;
        return { at, nodes: clip.nodes, commands: Array.isArray(clip.commands) ? clip.commands : [] };
    };
    if (doc?.kind === 'project') {
        return (doc.tracks ?? []).map((t, i) => asClip(t.clip, `tracks[${i}].clip`)).filter((c): c is Clip => c !== null);
    }
    const lone = asClip(doc, '');
    return lone ? [lone] : [];
}

const prefixed = (clip: Clip, rest: string) => (clip.at ? `${clip.at}.${rest}` : rest);

/** What the engine leaves out of the document to draw the rest: an old or misspelled value, mostly. */
/** Tells what a document states and nothing takes, for the commands that go on to draw it: but for what is in a material, which the picture tells. */
export async function tellLeftOut({ engine, document, messages }: EngineSession): Promise<void> {
    if (document === undefined) return;
    for (const { path: at, message } of await leftOutIssues(engine, document)) if (!/\), `(material|parts)\./.test(message)) messages.push({ type: 'warning', text: at ? `${at}: ${message}` : message });
}

async function leftOutIssues(engine: MotionScriptServerEngine, document: unknown): Promise<CheckIssue[]> {
    const clips = clipsOf(document);
    const tracks = (document as { tracks?: Array<{ id?: string }> }).tracks;
    const { issues } = await engine.timeline({ document });
    return issues.map(({ trackId, message, nodeId, commandId }) => {
        const clip = tracks === undefined ? clips[0] : clips.find((c) => c.at === `tracks[${tracks.findIndex((t) => t.id === trackId)}].clip`);
        const row = commandId !== undefined ? clip?.commands.findIndex((c) => c.id === commandId) : clip?.nodes.findIndex((n) => n.id === nodeId);
        const found = clip !== undefined && row !== undefined && row >= 0;
        return { severity: 'warning', path: found ? prefixed(clip, `${commandId !== undefined ? 'commands' : 'nodes'}[${row}]`) : '', message };
    });
}

/** `to` and `set` are the editor user's: an authored scene says what changes with the command that names it. */
function commandWarnings(clips: Clip[]): CheckIssue[] {
    const issues: CheckIssue[] = [];
    for (const clip of clips) {
        clip.commands.forEach((command, i) => {
            if (command.type === 'to' || command.type === 'set') {
                const target = clip.nodes.find((n) => n.id === command.targetId)?.type;
                issues.push({
                    severity: 'warning',
                    path: prefixed(clip, `commands[${i}]`),
                    message: `"${command.type}" sets raw props; animate with the command that names the change (moveTo, fadeTo, scaleTo, …).`,
                    fix: `\`motionscript nodes ${target ?? '<type>'}\` lists the commands it takes.`,
                });
            }
        });
    }
    return issues;
}

function isLocalMedia(value: string): boolean {
    if (/^[a-z][a-z0-9+.-]*:/i.test(value) || value.startsWith('//')) return false;
    return MEDIA_EXTENSIONS.has(path.extname(value.split(/[?#]/)[0]).toLowerCase());
}

/** What to say of a file that is named and can't be used, by where it is named; nothing for one that can. */
function fileChecker(assets: ScannedAssets): (value: string, path: string) => CheckIssue | null {
    const declared = new Set<string>();
    for (const table of Object.values(assets.manifest)) for (const key of Object.keys(table)) declared.add(key.replace(/^\//, ''));
    const skipped = new Map(assets.skipped.map((s) => [s.file, s.reason]));
    return (value, path) => {
        if (!isLocalMedia(value)) return null;
        const key = value.replace(/^\.?\//, '').split(/[?#]/)[0];
        if (declared.has(key)) return null;
        const why = skipped.get(key);
        return {
            severity: 'error',
            path,
            message: why ? `${value} is in public/ but cannot be used: ${why}.` : `${value} is not in public/.`,
            fix: why ? 'Run `motionscript doctor`.' : `Put the file at public/${key}, or fix the path (it is relative to public/).`,
        };
    };
}

function assetIssues(clips: Clip[], assets: ScannedAssets): CheckIssue[] {
    const check = fileChecker(assets), issues: CheckIssue[] = [];
    for (const clip of clips) {
        clip.nodes.forEach((node, i) => walkStrings(node.props, 'props', (value, where) => {
            const issue = check(value, prefixed(clip, `nodes[${i}].${where}`));
            if (issue) issues.push(issue);
        }));
    }
    return issues;
}

/** The missing files a document doesn't name itself: a component asks for them as it is drawn. */
function drawnAssetIssues(sample: LayoutSample, assets: ScannedAssets, components: readonly ScannedComponent[]): Map<string, CheckIssue> {
    const check = fileChecker(assets), issues = new Map<string, CheckIssue>();
    for (const { src, trackId } of sample.frames.flatMap((frame) => frame.assets ?? [])) {
        if (issues.has(src)) continue;
        const issue = check(src, namedIn(src, components) ?? sample.clips.find((c) => c.id === trackId)?.at ?? '');
        if (issue) issues.set(src, issue);
    }
    return issues;
}

/** `components/tree/node.tsx:12`, where the source says it as it is. */
function namedIn(src: string, components: readonly ScannedComponent[]): string | null {
    for (const { origin, files } of components) {
        for (const [file, source] of Object.entries(files)) {
            const at = source.indexOf(src);
            if (at >= 0) return `${origin}/${file}:${source.slice(0, at).split('\n').length}`;
        }
    }
    return null;
}

/** The largest absolute coordinate in path data, given as SVG text, commands or points. */
function pathExtent(data: unknown): number {
    const text = typeof data === 'string' ? data : JSON.stringify(data);
    return Math.max(0, ...(text.match(/-?\d*\.?\d+(?:e[-+]?\d+)?/gi) ?? []).map((n) => Math.abs(Number(n))).filter(Number.isFinite));
}

/**
 * A `path`'s `data` is a unit box (−0.5…0.5, y down) stretched to its width and height; pixel coordinates overflow it.
 * A `moveTo` path is the other way round: its points are `x`/`y` values, so unit-box data barely moves the node.
 */
function pathIssues(clips: Clip[]): CheckIssue[] {
    const issues: CheckIssue[] = [];
    for (const clip of clips) {
        clip.commands.forEach((command, i) => {
            const walked = command.args?.path;
            if (walked === undefined || walked === null) return;
            const extent = pathExtent(walked);
            if (extent > 0 && extent <= 2) {
                issues.push({
                    severity: 'warning',
                    path: prefixed(clip, `commands[${i}].args.path`),
                    message: `This path's coordinates only reach ${extent}, but a ${command.type ?? 'move'} path is walked in x/y units (pixels from the centre, y up), so the node moves about ${Math.round(extent * 2)} px.`,
                    fix: 'Write the path in pixels, as you would x and y: a path node\'s unit-box data does not carry over.',
                });
            }
        });
        for (const [i, node] of clip.nodes.entries()) {
            if (node.type !== 'path' || node.props?.data === undefined) continue;
            const extent = pathExtent(node.props.data);
            if (extent > 2) {
                issues.push({
                    severity: 'warning',
                    path: prefixed(clip, `nodes[${i}].props.data`),
                    message: `This path's coordinates reach ${extent}, but path data is a unit box (−0.5 to 0.5, y down) stretched to the node's width and height, so it is drawn about ${Math.round(extent * 2)}× too large.`,
                    fix: 'Divide the coordinates by the shape\'s size so they span −0.5…0.5, and set width and height to that size in pixels.',
                });
            }
        }
    }
    return issues;
}

/** The named alignment a person most likely meant: `bottom` → `bottomCenter`, `top-left` → `topLeft`. */
export function nearestAlignment(value: string): string | undefined {
    const words = value.toLowerCase().replace(/[^a-z]+/g, ' ').trim().split(' ').filter((w) => w && w !== 'center' && w !== 'middle' && w !== 'centre');
    const vertical = words.find((w) => w === 'top' || w === 'bottom');
    const horizontal = words.find((w) => w === 'left' || w === 'right');
    const key = vertical && horizontal ? `${vertical}${horizontal[0].toUpperCase()}${horizontal.slice(1)}`
        : vertical ? `${vertical}Center`
            : horizontal ? `center${horizontal[0].toUpperCase()}${horizontal.slice(1)}`
                : words.length === 0 ? 'center' : undefined;
    return key && alignmentOps.isKey(key) ? key : undefined;
}

/** Props and command arguments of kind `alignment` (`pivot`, `align`, `targetAnchor`) take one of nine names or a point. */
async function alignmentIssues(clips: Clip[], engine: MotionScriptServerEngine): Promise<CheckIssue[]> {
    const types = new Map<string, ServerNodeType | null>();
    const typeOf = async (key: string | undefined) => {
        if (!key) return null;
        if (!types.has(key)) types.set(key, await engine.nodeType(key));
        return types.get(key) ?? null;
    };
    const issues: CheckIssue[] = [];
    const visit = (value: unknown, where: string) => {
        if (typeof value !== 'string' || alignmentOps.isKey(value)) return;
        const near = nearestAlignment(value);
        issues.push({
            severity: 'error',
            path: where,
            message: `"${value}" is not an alignment: use one of ${alignmentOps.keys.join(', ')}, or a point {x, y} from -1 to 1 (y up).`,
            ...(near && { fix: `Use "${near}".` }),
        });
    };
    for (const clip of clips) {
        for (const [i, node] of clip.nodes.entries()) {
            const type = await typeOf(node.type);
            if (!type || !node.props) continue;
            for (const [prop, value] of Object.entries(node.props)) {
                if (type.properties[prop]?.kind === 'alignment') visit(value, prefixed(clip, `nodes[${i}].props.${prop}`));
            }
        }
        for (const [i, command] of clip.commands.entries()) {
            if (!command.args || !command.type) continue;
            const target = clip.nodes.find((n) => (n.id ?? '') === (command.targetId ?? ''));
            const args = (await typeOf(target?.type))?.commands[command.type]?.args;
            if (!args) continue;
            // `pivot` (moveTo, rotateTo, scaleTo) is an alignment every 2D move takes, though no command lists it.
            const keys = new Set([...args.filter((a) => a.kind === 'alignment').map((a) => a.key), ...(args.some((a) => a.key === 'pivot') ? [] : ['pivot'])]);
            for (const key of keys) visit(command.args[key], prefixed(clip, `commands[${i}].args.${key}`));
        }
    }
    return issues;
}

const HEX = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

/** A themed document names its colours, so another theme (`still --theme`, `init --theme`) swaps every one; a literal stays put. */
function hexIssues(document: unknown, clips: Clip[]): CheckIssue[] {
    const doc = document as { theme?: { colors?: Record<string, unknown> }; tracks?: Array<{ clip?: { theme?: { colors?: Record<string, unknown> } } }> };
    const tokens = new Set([...Object.keys(doc?.theme?.colors ?? {}), ...(doc?.tracks ?? []).flatMap((t) => Object.keys(t.clip?.theme?.colors ?? {}))]);
    if (tokens.size === 0) return [];
    const issues: CheckIssue[] = [];
    const fix = `Use a theme colour by name: ${[...tokens].map((t) => `"${t}"`).join(', ')} (\`"primary/50"\` for half its alpha).`;
    const visit = (value: unknown, where: string, owner: string) => {
        const literals: Array<{ hex: string; at: string }> = [];
        walkStrings(value, where, (s, at) => {
            if (HEX.test(s.trim()) && !/\.text$/.test(at)) literals.push({ hex: s, at });
        });
        const [first] = literals;
        if (first) {
            issues.push({ severity: 'warning', path: first.at, message: `${owner} sets the colour ${first.hex} by value, though the document has a theme: a theme change leaves it as it is.`, fix });
        }
    };
    for (const clip of clips) {
        clip.nodes.forEach((node, i) => visit(node.props, prefixed(clip, `nodes[${i}].props`), `The ${node.type ?? 'node'}${node.id ? ` ${node.id}` : ''}`));
        clip.commands.forEach((command, i) => visit(command.args, prefixed(clip, `commands[${i}].args`), `The ${command.type ?? 'command'}${command.id ? ` ${command.id}` : ''}`));
    }
    return issues;
}

/**
 * The theme `themeSource` names (with its base), checked as a file (`checkTheme`), and whether it has moved past
 * the revision the document was compiled from. Warnings only: the document renders from its own compiled `theme`.
 */
function documentTheme(document: unknown, projectRoot: string): { found?: { theme: Theme; base?: Theme }; issues: CheckIssue[] } {
    const source = (document as { themeSource?: { id?: unknown; revision?: unknown } } | undefined)?.themeSource;
    if (!source || typeof source.id !== 'string') return { issues: [] };
    let found;
    try {
        found = sourceTheme(projectRoot, source.id);
    } catch (err) {
        if (!(err instanceof CliError)) throw err;
        return { issues: [{ severity: 'warning', path: 'themeSource', message: err.message, fix: err.fix }] };
    }
    if (!found) {
        return { issues: [{ severity: 'warning', path: 'themeSource', message: `The document was compiled from the theme "${source.id}", which is neither in themes/ nor built in.`, fix: `Put ${source.id}.theme.json in themes/, or start over with \`motionscript init --theme <id|path>\`.` }] };
    }
    const { theme, base, file } = found;
    const where = file ? path.relative(projectRoot, file) : `the built-in theme "${theme.id}"`;
    const issues: CheckIssue[] = checkTheme(theme, { base }).map((issue) => ({
        severity: 'warning',
        path: `${file ? path.relative(projectRoot, file) : `theme:${theme.id}`}${issue.path ? `#${issue.path}` : ''}`,
        message: `In ${where}: ${issue.message}`,
    }));
    if (typeof source.revision === 'number' && typeof theme.revision === 'number' && theme.revision > source.revision) {
        issues.push({ severity: 'warning', path: 'themeSource.revision', message: `The theme "${theme.id}" is at revision ${theme.revision}; this document was compiled from revision ${source.revision}.`, fix: 'Recompile the theme into the document to take its changes.' });
    }
    return { found: { theme, base }, issues };
}

/** Types that show something of their own rather than a look of the theme's. */
const OWN_LOOK = new Set(['canvas2d', 'text', 'image', 'video', 'svg']);

/** The document's node types a theme's styles are for: those that take a finish, and 3D stages. */
async function styledTypes(document: unknown, engine: MotionScriptServerEngine): Promise<Set<string>> {
    const styled = new Set<string>();
    const types = new Set(clipsOf(document).flatMap((clip) => clip.nodes.map((node) => node.type ?? '')));
    await Promise.all([...types].filter((type) => type && !OWN_LOOK.has(type)).map(async (type) => {
        const properties = (await engine.nodeType(type))?.properties;
        if (properties && ('finish' in properties || type === 'canvas3d')) styled.add(type);
    }));
    return styled;
}

/** A component wearing a style whose finish it has no prop for: it would be the one thing drawn flat. */
async function unreachedStyles(clips: readonly Clip[], components: ReadonlySet<string>, { theme, base }: { theme: Theme; base?: Theme }, engine: MotionScriptServerEngine): Promise<CheckIssue[]> {
    const styles = new Map([...(base?.styles ?? []), ...(theme.styles ?? [])].map((style) => [style.id, style]));
    const issues: CheckIssue[] = [];
    const told = new Set<string>();
    for (const clip of clips) {
        for (const [i, node] of clip.nodes.entries()) {
            const type = node.type ?? '';
            const style = styles.get(String(node.props?.variant));
            if (!style || !components.has(type) || told.has(type)) continue;
            if ((style.types?.[type]?.finish ?? style.props?.finish) === undefined || 'finish' in ((await engine.nodeType(type))?.properties ?? {})) continue;
            told.add(type);
            issues.push({
                severity: 'warning',
                path: `${clip.at ? `${clip.at}.` : ''}nodes[${i}]`,
                message: `The style "${style.id}" gives "${type}" a finish, but the component has no \`finish\`, so it is drawn flat.`,
                fix: 'Add `finish: Types.finish()` to its state and hand it on: `finish: () => state.finish` on each mesh, or `Paint.state` with `Paint.draw` in 2D.',
            });
        }
    }
    return issues;
}

/** Each file the theme's assets name that `init` would have copied into public/ and that is not there. */
function themeAssetIssues(theme: Theme, base: Theme | undefined, publicDir: string): CheckIssue[] {
    const assets = [...(base?.assets ?? []).filter((a) => !(theme.assets ?? []).some((b) => b.id === a.id)), ...(theme.assets ?? [])];
    return themeAssetFiles({ assets }).filter((f) => !isAssetUrl(f.src)).flatMap((f) => {
        const where = assetPublicPath(theme.id, f.src);
        if (fs.existsSync(path.join(publicDir, where))) return [];
        return [{
            severity: 'warning' as const,
            path: `theme:${theme.id}#assets.${f.asset.id}`,
            message: `The theme's ${f.asset.kind} "${f.asset.id}" is not in the project: public/${where} is missing.`,
            fix: `Copy ${f.src} from beside the theme file to public/${where}.`,
        }];
    });
}

/** The nodes drawn from map tiles; every other `geo…` node draws the outlines the kit ships. */
const TILED = /^geoMap(3d)?$/;

function geoIssues(clips: Clip[], publicDir: string): CheckIssue[] {
    const first = (matches: (type: string) => boolean): { path: string; type: string } | null => {
        for (const clip of clips) {
            const i = clip.nodes.findIndex((node) => typeof node.type === 'string' && matches(node.type));
            if (i >= 0) return { path: prefixed(clip, `nodes[${i}]`), type: String(clip.nodes[i].type) };
        }
        return null;
    };
    const issues: CheckIssue[] = [];
    const outlined = first((type) => /^geo[A-Z]/.test(type) && !TILED.test(type));
    if (outlined && geoDataDirs(publicDir).length === 0) {
        issues.push({ severity: 'warning', path: outlined.path, message: `No map data was found, so every ${outlined.type} draws nothing.`, fix: 'Reinstall @motionscript/cli (its @motionscript/geography ships the outlines), or put the data files in public/geo/v1/.' });
    }
    const tiled = first((type) => TILED.test(type));
    if (tiled && tileSets(publicDir).length === 0) {
        issues.push({ severity: 'warning', path: tiled.path, message: `No map tiles are set, so every ${tiled.type} draws bare land.`, fix: 'Name them in public/geo/maps.json: { "map": "https://…/map.pmtiles", "terrain": "https://…/terrain.pmtiles" }. https://motionscript.dev/docs/components/geography/map-tiles says how to host them.' });
    }
    return issues;
}

/** Each molecule a node asks for that neither the project nor the biology package has: it would draw nothing. */
async function bioIssues(clips: Clip[], publicDir: string): Promise<CheckIssue[]> {
    const { structureKey, compoundKey } = await import('@motionscript/biology/kit');
    const issues: CheckIssue[] = [];
    for (const clip of clips) for (const [i, node] of clip.nodes.entries()) {
        const [prop, keyOf] = node.type === 'macroMolecule' ? ['structure', structureKey] as const : node.type === 'smallMolecule' ? ['molecule', compoundKey] as const : [null, null];
        const name = prop === null ? undefined : node.props?.[prop];
        if (keyOf === null || typeof name !== 'string' || (await findBioFile(publicDir, keyOf(name))) !== null) continue;
        issues.push({
            severity: 'warning',
            path: prefixed(clip, `nodes[${i}].props.${prop}`),
            message: `No molecule "${name}" was found, so this ${node.type} draws nothing.`,
            fix: `Use one the biology kit ships, or put its file in public/bio/ (${name}.cif, .pdb or .sdf; the Protein Data Bank has them at rcsb.org).`,
        });
    }
    return issues;
}

async function fontIssues(clips: Clip[], assets: ScannedAssets, engine: MotionScriptServerEngine): Promise<CheckIssue[]> {
    const families = new Set(Object.values(assets.manifest.font).map((f) => f.fontFamily));
    const italics = new Set(Object.entries(assets.manifest.font).filter(([key]) => /@\d+i$/.test(key)).map(([, f]) => f.fontFamily));
    const defaults = new Map<string, string | undefined>();
    const issues: CheckIssue[] = [];
    const fix = `Use one of ${[...families].map((f) => `"${f}"`).join(', ')}, or add the family: \`motionscript fonts add "<Family>"\` (a Google Fonts family, italics included), or a file in public/fonts/ such as Lora-Bold.ttf or Lora-BoldItalic.ttf.`;
    for (const clip of clips) {
        for (const [i, node] of clip.nodes.entries()) {
            const own = node.props?.fontFamily;
            if (typeof own === 'string') {
                const base = own.replace(/\s+(italic|oblique)$/i, '');
                if (!families.has(own) && base !== own && families.has(base)) {
                    issues.push({ severity: 'warning', path: prefixed(clip, `nodes[${i}].props.fontFamily`), message: `"${own}" is not a family; italic is a style of "${base}".`, fix: `Set fontFamily "${base}" and fontStyle "italic".` });
                } else if (!families.has(own)) {
                    issues.push({ severity: 'warning', path: prefixed(clip, `nodes[${i}].props.fontFamily`), message: `"${own}" is not declared, so the text is set in a fallback face.`, fix });
                } else if (node.props?.fontStyle === 'italic' && !italics.has(own)) {
                    issues.push({ severity: 'warning', path: prefixed(clip, `nodes[${i}].props.fontStyle`), message: `"${own}" has no italic face in public/fonts, so this text is not set in a true italic.`, fix: `Add the italic: \`motionscript fonts add "${own}"\`, or a file such as ${own.replace(/\s+/g, '')}-Italic.ttf.` });
                }
                continue;
            }
            if (!node.type) continue;
            if (!defaults.has(node.type)) {
                const described = await engine.nodeType(node.type);
                const value = described?.properties.fontFamily?.default;
                defaults.set(node.type, typeof value === 'string' && value !== '' ? value : undefined);
            }
            const inherited = defaults.get(node.type);
            if (inherited && !families.has(inherited)) {
                issues.push({ severity: 'warning', path: prefixed(clip, `nodes[${i}]`), message: `A ${node.type} is set in "${inherited}" by default, which is not declared, so it falls back.`, fix: `Set props.fontFamily. ${fix}` });
            }
        }
    }
    return issues;
}

function walkStrings(value: unknown, where: string, visit: (value: string, where: string) => void): void {
    if (typeof value === 'string') visit(value, where);
    else if (Array.isArray(value)) value.forEach((v, i) => walkStrings(v, `${where}[${i}]`, visit));
    else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) walkStrings(v, `${where}.${k}`, visit);
}
