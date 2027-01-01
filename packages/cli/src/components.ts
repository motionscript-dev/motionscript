import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { bundleNodeFiles, componentKeyOf, NODE_ASSET_EXTENSIONS, NODE_ENTRY, NODE_SOURCE_EXTENSIONS, SHARED_DIR, type MotionScriptServerEngine, type NodeBundler, type SharedCode } from '@motionscript/server';
import type { CheckIssue } from './commands/check.js';
import { readKitRecord } from './library-kits.js';
import { declareMedia, type ScannedAssets } from './manifest.js';
import { cliVersion } from './paths.js';

// A project's own node types: `components/<slug>/node.tsx` and the files beside it, the same folder a host's library
// keeps (`library/nodes/<slug>/`), or a kit's parts together, `components/<kit>/<part>/node.tsx` with the code they
// share in `components/<kit>/shared/`. They are compiled here with native esbuild and registered on the engine as source. Nothing
// is installed in the project: a component imports `@motionscript/sdk/v1` and the kits' `/v1`, which link to the
// very modules this package loaded.

export const COMPONENTS_DIR = 'components';
/** The inspector config beside a component's source; read by a host's library, not compiled. */
export const NODE_CONFIG_FILE = 'node.json';
const NOT_SOURCE = new Set([NODE_CONFIG_FILE, 'playground.json', 'demo.json']);

export interface ScannedComponent {
    /** Its folder under `components/`: `gauge`, or `plots/gauge` for a kit's part. */
    slug: string;
    /** `components/<slug>`, `/`-separated. */
    origin: string;
    dir: string;
    /** Source files by path inside the folder, `/`-separated, `node.tsx` among them. */
    files: Record<string, string>;
    /** Its own media by path inside the folder: what its source's import of one stands for. */
    assets: Record<string, string>;
    /** The key `node.tsx` declares, or `null`. */
    key: string | null;
    /** `node.json`, parsed, when there is one. */
    config?: unknown;
    /** `shared/` beside it, for a kit's part. */
    shared?: SharedCode;
}

export interface ComponentBundle {
    component: ScannedComponent;
    script: string;
}

/** Every folder under `components/` holding a `node.tsx`, and every one a level down in a kit's folder, by slug. */
export function scanComponents(root: string): ScannedComponent[] {
    const base = path.join(root, COMPONENTS_DIR);
    return folders(base).flatMap((name) => {
        const dir = path.join(base, name);
        if (fs.existsSync(path.join(dir, NODE_ENTRY))) return [scanned(dir, name)];
        const parts = folders(dir).filter((part) => part !== SHARED_DIR && fs.existsSync(path.join(dir, part, NODE_ENTRY)));
        if (parts.length === 0) return [];
        const shared = sharedCodeIn(dir, name);
        return parts.map((part) => ({ ...scanned(path.join(dir, part), `${name}/${part}`), ...(shared && { shared }) }));
    });
}

function folders(dir: string): string[] {
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory() && !entry.name.startsWith('.')).map((entry) => entry.name).sort((a, b) => a.localeCompare(b));
}

function scanned(dir: string, slug: string): ScannedComponent {
    const files: Record<string, string> = {};
    const assets: Record<string, string> = {};
    for (const rel of componentFiles(dir)) {
        const bytes = fs.readFileSync(path.join(dir, rel));
        if (endsWithOneOf(rel, NODE_SOURCE_EXTENSIONS)) files[rel] = bytes.toString('utf8');
        else assets[rel] = assetKey(bytes, rel);
    }
    let config: unknown;
    const configFile = path.join(dir, NODE_CONFIG_FILE);
    if (fs.existsSync(configFile)) {
        try {
            config = JSON.parse(fs.readFileSync(configFile, 'utf8'));
        } catch {
            config = undefined;
        }
    }
    return { slug, origin: `${COMPONENTS_DIR}/${slug}`, dir, files, assets, key: componentKeyOf(files[NODE_ENTRY]), ...(config !== undefined && { config }) };
}

function sharedCodeIn(kitDir: string, kit: string): SharedCode | undefined {
    const dir = path.join(kitDir, SHARED_DIR);
    if (!fs.existsSync(dir)) return undefined;
    const files = componentFiles(dir).filter((rel) => endsWithOneOf(rel, NODE_SOURCE_EXTENSIONS));
    return { kit, files: Object.fromEntries(files.map((rel) => [rel, fs.readFileSync(path.join(dir, rel), 'utf8')])) };
}

function endsWithOneOf(file: string, extensions: readonly string[]): boolean {
    return extensions.some((ext) => file.toLowerCase().endsWith(ext));
}

/** Named by its bytes, so every copy of a component draws the same entry, in an editor's library as here. */
function assetKey(bytes: Buffer, file: string): string {
    return `component-asset/${createHash('sha256').update(bytes).digest('hex').slice(0, 32)}${path.extname(file).toLowerCase()}`;
}

/** Declares each component's own media to the engine, under the keys their source imports. */
export function declareComponentAssets(components: readonly ScannedComponent[], assets: ScannedAssets, ffprobe: string | null): CheckIssue[] {
    const issues: CheckIssue[] = [];
    for (const component of components) {
        for (const [rel, key] of Object.entries(component.assets)) {
            const src = `/_motionscript/${key}`;
            const file = path.join(component.dir, rel);
            const reason = declareMedia(assets.manifest, key, src, file, ffprobe);
            if (reason) issues.push({ severity: 'error', path: `${component.origin}/${rel}`, message: `Cannot be used: ${reason}.` });
            else assets.serve[src] = file;
        }
    }
    return issues;
}

function componentFiles(dir: string, prefix = ''): string[] {
    const out: string[] = [];
    for (const entry of fs.readdirSync(path.join(dir, prefix), { withFileTypes: true })) {
        if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.isDirectory()) out.push(...componentFiles(dir, rel));
        else if (entry.isFile() && !(prefix === '' && NOT_SOURCE.has(entry.name)) && (endsWithOneOf(rel, NODE_SOURCE_EXTENSIONS) || (rel.startsWith('assets/') && endsWithOneOf(rel, NODE_ASSET_EXTENSIONS)))) out.push(rel);
    }
    return out;
}

interface EsbuildMessage {
    text: string;
    location?: { file: string; line: number; column: number } | null;
}

/**
 * One script per component, from `.motionscript/cache/components/` when its files have not changed. A component that
 * does not compile is left out and reported, every one of them at once, by file and line.
 */
export async function bundleComponents(components: readonly ScannedComponent[], cacheDir: string): Promise<{ bundles: ComponentBundle[]; issues: CheckIssue[] }> {
    const bundles: ComponentBundle[] = [];
    const issues: CheckIssue[] = [];
    if (components.length === 0) return { bundles, issues };
    let esbuild: NodeBundler & { version: string } | undefined;
    for (const component of components) {
        if (component.key === null) {
            issues.push({ severity: 'error', path: `${component.origin}/${NODE_ENTRY}`, message: `${NODE_ENTRY} declares no component key.`, fix: 'Export one component: `export default component2d({ key: "myThing", … })`.' });
            continue;
        }
        esbuild ??= await import('esbuild') as unknown as NodeBundler & { version: string };
        const files = { ...component.files, ...component.assets };
        const hash = createHash('sha256').update(JSON.stringify([cliVersion(), esbuild.version, ...[files, component.shared?.files ?? {}].map((each) => Object.entries(each).sort(([a], [b]) => a.localeCompare(b))), component.shared?.kit])).digest('hex').slice(0, 24);
        const cached = path.join(cacheDir, `${hash}.js`);
        if (fs.existsSync(cached)) {
            bundles.push({ component, script: fs.readFileSync(cached, 'utf8') });
            continue;
        }
        try {
            const script = await bundleNodeFiles(esbuild, files, component.shared);
            fs.mkdirSync(cacheDir, { recursive: true });
            fs.writeFileSync(cached, script);
            bundles.push({ component, script });
        } catch (error) {
            const messages = (error as { errors?: EsbuildMessage[] }).errors;
            if (!messages?.length) {
                issues.push({ severity: 'error', path: `${component.origin}/${NODE_ENTRY}`, message: `Does not compile: ${(error as Error).message}` });
                continue;
            }
            for (const m of messages) {
                const at = m.location && m.location.file !== 'entry' ? `${fileOrigin(component, m.location.file)}:${m.location.line}:${m.location.column + 1}` : `${component.origin}/${NODE_ENTRY}`;
                // Every part of a kit meets the same fault in its shared code.
                if (issues.some((issue) => issue.path === at && issue.message === m.text)) continue;
                issues.push({ severity: 'error', path: at, message: m.text, fix: /is not a file of this component/.test(m.text) ? 'A component imports its own files by relative path (`./gear`) and the engine by `@motionscript/sdk/v1`.' : undefined });
            }
        }
    }
    return { bundles, issues: issues.map(dropUndefinedFix) };
}

/** Where a file a bundle names (`node:gear.ts`, `shared:frame.ts`) is in the project. */
const fileOrigin = (component: ScannedComponent, file: string) =>
    file.startsWith(`${SHARED_DIR}:`) ? `${COMPONENTS_DIR}/${component.shared!.kit}/${file.replace(':', '/')}` : `${component.origin}/${file.replace(/^node:/, '')}`;

function dropUndefinedFix(issue: CheckIssue): CheckIssue {
    if (issue.fix !== undefined) return issue;
    const { fix: _fix, ...rest } = issue;
    return rest;
}

/** What registering the bundles left: the key each slug registered under, and what failed. */
export interface RegisteredComponents {
    found: ScannedComponent[];
    keys: Map<string, string>;
    issues: CheckIssue[];
}

/** Registers every bundle on `engine`; a key a kit or the engine already has is refused rather than replaced. */
export async function registerComponents(engine: MotionScriptServerEngine, components: ScannedComponent[], cacheDir: string): Promise<RegisteredComponents> {
    const { bundles, issues } = await bundleComponents(components, cacheDir);
    const keys = new Map<string, string>();
    if (bundles.length === 0) return { found: components, keys, issues };
    const taken = new Set(Object.keys((await engine.vocabulary()).nodes));
    const claimed = new Map<string, string>();
    for (const { component, script } of bundles) {
        const key = component.key!;
        const where = `${component.origin}/${NODE_ENTRY}`;
        if (taken.has(key)) {
            issues.push({ severity: 'error', path: where, message: `The key "${key}" is already a node type (a kit's or the engine's), so this component is not registered.`, fix: `Rename it: \`key: "my${key[0].toUpperCase()}${key.slice(1)}"\`.` });
            continue;
        }
        const other = claimed.get(key);
        if (other) {
            issues.push({ severity: 'error', path: where, message: `The key "${key}" is also ${other}'s.`, fix: 'Give each component its own key.' });
            continue;
        }
        try {
            await engine.registerNode(script);
            claimed.set(key, component.origin);
            keys.set(component.slug, key);
        } catch (error) {
            const message = (error as Error).message;
            // An import nothing answers is reported by the lint, with its file and line.
            if (/isn't available to a custom node/.test(message)) continue;
            issues.push({ severity: 'error', path: where, message: `Does not load: ${message}` });
        }
    }
    return { found: components, keys, issues };
}

// ---------------------------------------------------------------------------------------------------------------
// The design rules, as warnings: one object, few props, paint with fills and strokes, named commands, /v1 imports.
// ---------------------------------------------------------------------------------------------------------------

const STABLE = /^@motionscript\/(?:sdk\/v[12](?:\/component)?|(?:code|math)\/v[12])$/;
const LINKED = /^@motionscript\/(?:sdk(?:\/component)?|core(?:\/component|\/sdk)?|(?:code|math)(?:\/kit)?|math\/tex)$/;
/** What was a package and is a Library kit now. */
const KIT = /^@motionscript\/(biology|charts|geography)(?:\/|$)/;
const IMPORT = /\bfrom\s*(["'])([^"'\n]+)\1|\bimport\s*\(?\s*(["'])([^"'\n]+)\3|\brequire\s*\(\s*(["'])([^"'\n]+)\5/g;
const COLOUR_PROP = /colou?r$/i;
const WEIGHT_PROP = /^(?:line|stroke|border|outline|edge)(?:width|weight)$|thickness$|^(?:label|text|title|font)size$/i;
const MAX_PROPS = 8;

/** `source` with comments blanked, strings kept (a URL's `//` is not a comment), offsets unchanged. */
export function blankSource(source: string): string {
    let out = '';
    for (let i = 0; i < source.length;) {
        const two = source.slice(i, i + 2);
        if (two === '//' || two === '/*') {
            const end = two === '//' ? source.indexOf('\n', i) : source.indexOf('*/', i + 2);
            const stop = end === -1 ? source.length : two === '//' ? end : end + 2;
            out += source.slice(i, stop).replace(/[^\n]/g, ' ');
            i = stop;
        } else if (source[i] === '"' || source[i] === "'" || source[i] === '`') {
            const stop = Math.min(skipString(source, i), source.length);
            out += source.slice(i, stop);
            i = stop;
        } else {
            out += source[i++];
        }
    }
    return out;
}

function lineOf(text: string, at: number): number {
    return text.slice(0, at).split('\n').length;
}

function skipString(text: string, at: number): number {
    const quote = text[at];
    let j = at + 1;
    while (j < text.length && text[j] !== quote) j += text[j] === '\\' ? 2 : 1;
    return j + 1;
}

/** The properties directly inside the object literal opening at `open`: each name and where its value starts. */
export function objectEntries(text: string, open: number): Array<{ name: string; value: number }> {
    const out: Array<{ name: string; value: number }> = [];
    let depth = 0;
    let expect = true;
    for (let i = open + 1; i < text.length;) {
        const c = text[i];
        if (c === '"' || c === "'" || c === '`') {
            const end = skipString(text, i);
            if (depth === 0 && expect) {
                const after = /^\s*[:(]/.exec(text.slice(end));
                if (after) out.push({ name: text.slice(i + 1, end - 1), value: end + after[0].length - (after[0].endsWith('(') ? 1 : 0) });
                expect = false;
            }
            i = end;
            continue;
        }
        if (c === '{' || c === '[' || c === '(') depth++;
        else if (c === '}' || c === ']' || c === ')') {
            if (depth === 0) break;
            depth--;
        } else if (depth === 0) {
            if (c === ',') expect = true;
            else if (expect && /[A-Za-z_$]/.test(c)) {
                const m = /^([A-Za-z_$][\w$]*)\s*([:(]?)/.exec(text.slice(i));
                if (m && m[2]) out.push({ name: m[1], value: i + m[0].length - (m[2] === '(' ? 1 : 0) });
                expect = false;
                i += m ? m[1].length : 1;
                continue;
            } else if (!/\s/.test(c)) expect = false;
        }
        i++;
    }
    return out;
}

/** The names directly inside the object literal a spec property (`state`, `commands`) is written as, with lines. */
function specObject(text: string, name: string): Array<{ name: string; line: number }> | null {
    const call = /\bcomponent(?:2d|3d|Audio)\s*\(\s*\{/.exec(text);
    if (!call) return null;
    const entry = objectEntries(text, call.index + call[0].length - 1).find((e) => e.name === name);
    if (!entry) return null;
    const open = text.slice(entry.value).search(/\S/) + entry.value;
    if (text[open] !== '{') return null;
    return objectEntries(text, open).map((e) => ({ name: e.name, line: lineOf(text, e.value) }));
}

/** Whether the prop `name` goes into a script's `uniforms` or a light, sky or fog: those take a colour, not a fill. */
export function feedsScript(text: string, name: string): boolean {
    const used = new RegExp(`(?<![\\w$])${name.replace(/\$/g, '\\$')}(?![\\w$])`);
    for (const call of text.matchAll(/\buniforms\s*[:=]\s*(\{)|\b(?:Light|Env|Fog)\s*\.\s*\w+\s*(\()|\.\s*(?:light|environment|fog)\s*(\()/g)) {
        const open = (call.index ?? 0) + call[0].length - 1;
        let depth = 0, end = open;
        do {
            const c = text[end];
            if (c === '"' || c === "'" || c === '`') { end = skipString(text, end); continue; }
            if (c === '{' || c === '(' || c === '[') depth++;
            else if (c === '}' || c === ')' || c === ']') depth--;
            end++;
        } while (depth > 0 && end < text.length);
        const given = text.slice(open, end);
        if (used.test(given) || (call[1] && given.includes('...'))) return true;
    }
    return false;
}

/**
 * The line of a 2D `render` that paints nothing: it never calls a painting method on its context nor hands the
 * context on (`Paint.draw(ctx, …)`, a kit's helper), and the spec has no `children`. A Graphics2D it returns is
 * dropped without an error. `null` where that cannot be told from the source (a render named elsewhere, a
 * destructured context), so the warning only fires when it is certain.
 */
export function silentRender(text: string): number | null {
    const call = /\bcomponent2d\s*\(\s*\{/.exec(text);
    if (!call) return null;
    const entries = objectEntries(text, call.index + call[0].length - 1);
    const at = entries.findIndex((e) => e.name === 'render');
    if (at === -1 || entries.some((e) => e.name === 'children')) return null;
    const start = entries[at].value;
    const body = text.slice(start, entries[at + 1]?.value ?? text.length);
    const param = /^\s*(?:async\s+)?(?:function\b[^(]*)?\(\s*([A-Za-z_$][\w$]*)/.exec(body) ?? /^\s*(?:async\s+)?([A-Za-z_$][\w$]*)\s*=>/.exec(body);
    if (!param) return null;
    const rest = body.slice(param[0].length);
    const ctx = param[1].replace(/\$/g, '\\$');
    if (new RegExp(`[(,]\\s*${ctx}\\s*[,)]`).test(rest)) return null;
    if (new RegExp(`\\b${ctx}\\s*\\.\\s*(?:draw|children|repeat|tile|merge|target|scene3D)\\s*\\(`).test(rest)) return null;
    return lineOf(text, start);
}

/** The design-rule warnings (and unlinkable imports) for the registered components of a document's project. */
export async function componentIssues(registered: RegisteredComponents, engine: MotionScriptServerEngine, documentTypes: ReadonlySet<string>): Promise<CheckIssue[]> {
    const issues: CheckIssue[] = [];
    // A shape's commands (moveTo, fillTo, strokeTo…) are what a spread of `Paint.commands` and the node bring along.
    const builtIn = new Set(Object.keys((await engine.nodeType('rect'))?.commands ?? {}));
    const kits = new Set<string>();
    for (const component of registered.found) {
        const sources = Object.entries(component.files).map(([file, source]): [string, string] => [`${component.origin}/${file}`, source]);
        if (component.shared && !kits.has(component.shared.kit)) {
            kits.add(component.shared.kit);
            sources.push(...Object.entries(component.shared.files).map(([file, source]): [string, string] => [`${COMPONENTS_DIR}/${component.shared!.kit}/${SHARED_DIR}/${file}`, source]));
        }
        for (const [file, source] of sources) {
            if (file.endsWith('.wgsl')) continue;
            const text = blankSource(source);
            for (const m of text.matchAll(IMPORT)) {
                const specifier = m[2] ?? m[4] ?? m[6];
                if (specifier.startsWith('.') || STABLE.test(specifier)) continue;
                const at = `${file}:${lineOf(text, m.index ?? 0)}`;
                if (LINKED.test(specifier)) {
                    const versioned = specifier.replace(/^(@motionscript\/(?:sdk|code|math))(\/component)?$/, '$1/v1$2').replace(/^@motionscript\/core(?:\/sdk)?$/, '@motionscript/sdk/v1').replace(/^@motionscript\/core\/component$/, '@motionscript/sdk/v1/component');
                    issues.push({ severity: 'warning', path: at, message: `Imports "${specifier}", which moves with every release.`, ...(STABLE.test(versioned) && { fix: `Import "${versioned}".` }) });
                } else if (KIT.test(specifier)) {
                    const kit = KIT.exec(specifier)![1];
                    issues.push({ severity: 'error', path: at, message: `Imports "${specifier}", which is the Library kit "${kit}" now, not a package.`, fix: `Run \`motionscript add ${kit}\`, then change the copy in ${COMPONENTS_DIR}/${kit}/.` });
                } else {
                    issues.push({ severity: 'error', path: at, message: `Imports "${specifier}", which a component cannot load: nothing is installed beside it.`, fix: 'Import the engine from "@motionscript/sdk/v1", formulas from "@motionscript/math/v1"; put anything else in a file of the component.' });
                }
            }
        }
        const key = registered.keys.get(component.slug);
        const main = blankSource(component.files[NODE_ENTRY] ?? '');
        const where = `${component.origin}/${NODE_ENTRY}`;
        // A Library kit's part was reviewed as it is: the design rules are for what is written here.
        const authored = readKitRecord(component.config) === null;
        for (const command of (authored && specObject(main, 'commands')) || []) {
            if (command.name === 'to' || command.name === 'set') {
                issues.push({ severity: 'warning', path: `${where}:${command.line}`, message: `A command named "${command.name}" sets raw props; name it for the change it makes (levelTo, open, spin).` });
            } else if (builtIn.has(command.name)) {
                issues.push({ severity: 'warning', path: `${where}:${command.line}`, message: `"${command.name}" is already a command every shape takes, so one of the two is lost.`, fix: 'Name it for this component\'s own change.' });
            }
        }
        const silent = silentRender(main);
        if (silent !== null) {
            issues.push({
                severity: 'warning',
                path: `${where}:${silent}`,
                message: 'Its render never draws, so the node shows nothing: a Graphics2D it builds or returns is dropped.',
                fix: 'Paint it: `ctx.draw(graphics)`, or `Paint.draw(ctx, state, graphics)` to use its fill and stroke; `ctx.children()` draws its children.',
            });
        }
        const state = (authored && specObject(main, 'state')) || [];
        const described = key ? await engine.nodeType(key) : null;
        if (state.length > MAX_PROPS) {
            issues.push({ severity: 'warning', path: where, message: `It declares ${state.length} props of its own; a component is one object with a few (at most ${MAX_PROPS}).`, fix: 'Drop the ones nobody sets, and split a component that draws several objects into several.' });
        }
        for (const prop of state) {
            const kind = described?.properties[prop.name]?.kind;
            const at = `${where}:${prop.line}`;
            if (kind === 'boolean') {
                issues.push({ severity: 'warning', path: at, message: `"${prop.name}" is a switch; an optional part is a fill or stroke left empty.`, fix: 'Spread `Paint.state` (fill, stroke) or give the part its own fill, empty by default.' });
            } else if ((COLOUR_PROP.test(prop.name) || kind === 'color') && !feedsScript(main, prop.name)) {
                issues.push({ severity: 'warning', path: at, message: `"${prop.name}" is a colour prop; a component paints with fills and strokes.`, fix: /\bcomponent3d\b/.test(main) ? 'Declare it `Types.fill("primary")` and give it to the mesh: `fill: () => state.fill`.' : 'Use `fill`/`stroke` from `Paint.state`, or a Fill-typed prop for a second part.' });
            } else if (WEIGHT_PROP.test(prop.name)) {
                issues.push({ severity: 'warning', path: at, message: `"${prop.name}" sets a line weight or text size; a stroke carries its own weight, and text takes its style.`, fix: 'Use a stroke (`{ weight, fill }`) or a text style instead.' });
            }
        }
        if (key && !documentTypes.has(key)) {
            issues.push({ severity: 'warning', path: component.origin, message: `The document never uses "${key}".`, fix: `Add a node of type "${key}", or delete the folder.` });
        }
    }
    return issues;
}

/** `my gauge` → `my-gauge` (the folder) and `myGauge` (the key). */
export function componentNames(name: string): { slug: string; key: string } {
    const words = name.trim().replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(/[^A-Za-z0-9]+/).filter(Boolean).map((w) => w.toLowerCase());
    if (words.length === 0) return { slug: 'component', key: 'component' };
    const key = words.map((w, i) => (i === 0 ? w : w[0].toUpperCase() + w.slice(1))).join('');
    return { slug: words.join('-'), key: /^[a-z]/.test(key) ? key : `c${key}` };
}

/** A starting component: state, one named command and a render, painted with its own fill and stroke. */
export function componentTemplate(key: string): string {
    return `import { component2d, Graphics2D, Paint, Types } from "@motionscript/sdk/v1";

/**
 * One object with a state of its own. Paint it with \`fill\` and \`stroke\` (an empty one is an absent part), keep the
 * props few, and give every change a named command a document calls: \`{ "type": "levelTo", "args": { "level": 1 } }\`.
 */
export default component2d({
    key: "${key}",
    state: {
        ...Paint.state,
        /** How full it is, 0 to 1. */
        level: Types.number(0.25, { min: 0, max: 1 }),
    },
    commands: {
        ...Paint.commands,
        levelTo: { args: ["level"] },
    },
    render: (ctx, state) => {
        const { width, height } = ctx.size;
        const filled = width * state.level;
        Paint.draw(ctx, state, new Graphics2D().rect({ width: filled, height, x: (filled - width) / 2, y: 0, cornerRadius: height / 2 }));
    },
});
`;
}

/** The same in 3D: one solid in metres, its materials by part, and a number a command moves. */
export function component3dTemplate(key: string): string {
    return `import { component3d, Material, Solid, Types } from "@motionscript/sdk/v1";

// Metres: every other size is worked out from these.
const HEIGHT = 0.1, RADIUS = 0.042, WALL = 0.004, FLOOR = 0.008;

const handle = Solid.tube({
    points: [[RADIUS - 0.002, 0.08, 0], [RADIUS + 0.03, 0.082, 0], [RADIUS + 0.032, 0.04, 0], [RADIUS - 0.004, 0.024, 0]],
    radius: 0.0055, segments: 32,
});
const body = Solid.cylinder({ radius: [RADIUS, RADIUS - 0.004], height: HEIGHT, position: [0, HEIGHT / 2, 0], segments: 96 })
    // What cuts reaches past the rim, so that no two faces share a plane.
    .subtract(Solid.cylinder({ radius: [RADIUS - WALL, RADIUS - 0.004 - WALL], height: HEIGHT, position: [0, HEIGHT / 2 + FLOOR, 0], segments: 96 }))
    // Real edges are never sharp.
    .bevel({ width: 0.0014, segments: 3 });
const cup = body.union(handle);

/**
 * One object, its foot at y 0 and its front to +z. Give each material beside the main one a \`part\`, keep the props few,
 * and give every change a named command a document calls: \`{ "type": "levelTo", "args": { "level": 0.55 } }\`.
 * A theme's style (\`"variant": "solid"\`) fills in \`fill\` and \`finish\`, how the theme lays a colour on.
 */
export default component3d({
    key: "${key}",
    state: {
        fill: Types.fill("#2f6f73"),
        finish: Types.finish,
        /** How full it is, 0 to 1. */
        level: Types.number(0.9, { min: 0, max: 1 }),
    },
    commands: {
        levelTo: { args: ["level"] },
    },
    render: (ctx, { fill, finish, level }) => {
        const deep = (HEIGHT - FLOOR - 0.004) * level;
        const coffee = Solid.cylinder({ radius: RADIUS - WALL - 0.0015, height: deep, position: [0, FLOOR + deep / 2, 0], segments: 96, part: "coffee" });
        ctx.draw(Material.mesh({
            fill,
            finish,
            // A finish lays colours on flat, so the glaze and the wet coffee are only for a cup without one.
            material: finish ? undefined : { roughness: 0.28, coat: { amount: 0.6, roughness: 0.08 } },
            parts: { coffee: finish ? { fill: "#24110a" } : { fill: "#24110a", roughness: 0.12 } },
        }, Solid.group(cup, deep > 0.001 && coffee)));
    },
});
`;
}

/** A scene of a 3D component's own: a stage lit for a small object, a table under it, and a camera that drifts. */
export function component3dNodes(key: string, duration: number): { nodes: object[]; commands: object[] } {
    return {
        nodes: [
            {
                id: 'stage', type: 'canvas3d', parentId: null, layerOrder: 1,
                props: {
                    fill: '#d3d5d8', target: [0.012, 0.045, 0], orbit: 60, elevation: 34, distance: 0.68, lens: 85, fStop: 11,
                    environment: { type: 'studio', intensity: 1 },
                    lights: [
                        { type: 'softBox', intensity: 0.8, position: [-0.35, 0.3, 0.3], target: [0, 0.05, 0], width: 0.25, height: 0.4 },
                        { type: 'softBox', intensity: 0.25, position: [0.4, 0.2, 0.1], target: [0, 0.05, 0], width: 0.1, height: 0.4 },
                    ],
                },
            },
            { id: key, type: key, parentId: 'stage', layerOrder: 0, props: {} },
        ],
        commands: [
            { id: 'look-around', type: 'orbitTo', targetId: 'stage', at: 0, duration, args: { orbit: 80 } },
            { id: 'drink', type: 'levelTo', targetId: key, at: duration * 0.2, duration: duration * 0.6, args: { level: 0.55 } },
        ],
    };
}

/** Writes `components/<slug>/node.tsx`; refuses to replace one unless `force`. */
export function scaffoldComponent(root: string, name: string, { force = false, in3d = false } = {}): { slug: string; key: string; file: string; existed: boolean } {
    const { slug, key } = componentNames(name);
    const file = path.join(root, COMPONENTS_DIR, slug, NODE_ENTRY);
    const existed = fs.existsSync(file);
    if (!existed || force) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, in3d ? component3dTemplate(key) : componentTemplate(key));
    }
    return { slug, key, file, existed };
}
