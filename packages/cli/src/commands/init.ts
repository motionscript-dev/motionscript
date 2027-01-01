import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DOCUMENT_FORMAT_VERSION } from '@motionscript/core';
import { numberFlag, parseSize, type Flags } from '../args.js';
import { component3dNodes, scaffoldComponent } from '../components.js';
import type { Context } from '../context.js';
import { KIT_PACKAGES } from '../kits.js';
import { scanAssets } from '../manifest.js';
import { CliError, type Outcome } from '../output.js';
import { cacheFamilies, copyFamily } from '../font-cache.js';
import { DEFAULT_DOCUMENT } from '../project.js';
import type { Theme, ThemeSource, ThemeTokens } from '@motionscript/sdk/theme';
import { mergeTheme } from '@motionscript/sdk/theme';
import { baseOf, compile, copyThemeAssets, copyThemeFiles, loadThemes, pickAuto, PROJECT_THEMES, readRecent, recordPick, resolveTheme, sourceOf, themeFiles, themeGuide, tokensFor } from '../themes.js';
import { cliVersion, THEMES_DIR } from '../paths.js';

/** The starter scene; with a theme, its colours and type are the theme's tokens and presets instead of literals. */
export function starterDocument(options: { name: string; width: number; height: number; fps: number; duration: number; theme?: ThemeTokens; themeSource?: ThemeSource }) {
    const { name, width, height, fps, duration, theme, themeSource } = options;
    const title = theme
        ? { text: name, variant: 'title', opacity: 0 }
        : { text: name, fontSize: Math.round(Math.min(width, height) / 10), fill: '#ffffff', opacity: 0 };
    return {
        formatVersion: DOCUMENT_FORMAT_VERSION,
        kind: 'project',
        name,
        fps,
        viewport: { width, height },
        ...(theme && { theme }),
        ...(themeSource && { themeSource }),
        tracks: [
            {
                id: 'scene-1',
                name: 'Scene 1',
                startAt: 0,
                duration,
                clip: {
                    kind: 'composition',
                    nodes: [
                        { id: '', type: 'canvas2d', parentId: null, layerOrder: 0, props: { fill: theme ? 'background' : '#0f1115' } },
                        {
                            id: 'title',
                            type: 'text',
                            parentId: null,
                            layerOrder: 1,
                            props: title,
                        },
                    ],
                    commands: [
                        { id: 'title-in', type: 'fadeTo', targetId: 'title', at: 0.5, duration: 1, args: { opacity: 1 } },
                    ],
                },
            },
        ],
    };
}

const PROJECT_ENTRY = `// Node types this project's documents may name: formulas and code, plus any component of your own.
// A Library kit's parts come from './motionscript', once \`motionscript add\` has written it.
${KIT_PACKAGES.map((pkg, i) => `import { NODES as kit${i} } from '${pkg}';`).join('\n')}

export const nodes = [${KIT_PACKAGES.map((_, i) => `...kit${i}`).join(', ')}];
`;

export async function init(ctx: Context): Promise<Outcome> {
    const { flags, positionals, cwd } = ctx.inv;
    const dir = path.resolve(cwd, positionals[0] ?? '.');
    if (flags.component !== undefined) return initComponent(dir, flags.component, flags);
    if (flags['3d']) throw new CliError('--3d is for a component.', 'Name it: `motionscript init --component "Mug" --3d`.', 'INVALID_OPTION');
    const { width, height } = parseSize(flags.size);
    const fps = numberFlag(flags.fps, 'fps') ?? 30;
    const duration = numberFlag(flags.duration, 'duration') ?? 5;
    const name = flags.name ?? (path.basename(dir) || 'video');
    const documentPath = path.join(dir, DEFAULT_DOCUMENT);
    if (fs.existsSync(documentPath) && !flags.force) {
        throw new CliError(`${documentPath} already exists.`, 'Edit it, or pass --force to replace it with a new starter.', 'ALREADY_EXISTS');
    }
    const written: string[] = [];
    const write = (file: string, content: string, keep = false) => {
        if (keep && fs.existsSync(file)) return;
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, content);
        written.push(path.relative(dir, file));
    };
    fs.mkdirSync(path.join(dir, 'public'), { recursive: true });
    const themed = flags.theme !== undefined ? await themeProject(ctx, path.join(dir, 'public')) : undefined;
    write(documentPath, `${JSON.stringify(starterDocument({ name, width, height, fps, duration, theme: themed?.tokens, themeSource: themed?.source }), null, 2)}\n`);
    if (themed) {
        // A theme from a file travels with the project (with a base from a file), so `check` can still read it; a
        // built-in is found by id.
        for (const own of themed.files) write(path.join(dir, PROJECT_THEMES, `${own.id}.theme.json`), `${JSON.stringify(own, null, 2)}\n`);
        written.push(...copyThemeFiles(themed.merged, themed.dir, dir));
        const { sheet, plates } = themeFiles(themed.merged, path.join(dir, PROJECT_THEMES));
        const local = (file: string | undefined) => file && path.relative(dir, file).split(path.sep).join('/');
        write(path.join(dir, 'THEME.md'), themeGuide(themed.merged, themed.tokens, themed.source, {
            sheet: local(sheet),
            plates: plates.map((plate) => ({ ...plate, document: local(plate.document), picture: local(plate.picture) })),
        }));
    }
    if (themed) {
        for (const asset of themed.assets) {
            if (asset.missing) ctx.io.err(`warning: the theme's asset ${asset.id} names ${asset.src}, which is not beside the theme file; it was not copied.`);
            else written.push(path.join('public', asset.path));
        }
    }
    write(path.join(dir, '.gitignore'), 'out/\nnode_modules/\n.motionscript/\n', true);

    let installed: boolean | undefined;
    if (flags.code) {
        const version = cliVersion();
        const dependencies: Record<string, string> = {
            '@motionscript/core': version,
            '@motionscript/sdk': version,
            '@motionscript/server': version,
            ...Object.fromEntries(KIT_PACKAGES.map((pkg) => [pkg, version])),
        };
        write(path.join(dir, 'package.json'), `${JSON.stringify({
            name: name.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'video',
            private: true,
            type: 'module',
            dependencies,
            devDependencies: { '@motionscript/cli': version },
        }, null, 2)}\n`, true);
        write(path.join(dir, 'src', 'project.ts'), PROJECT_ENTRY, true);
        if (!flags['no-install']) {
            ctx.io.err('Installing the engine (npm install)…');
            const npm = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['install', '--no-fund', '--no-audit'], {
                cwd: dir,
                stdio: ['ignore', 2, 2],
                shell: process.platform === 'win32',
            });
            installed = !npm.error && npm.status === 0;
            if (!installed) throw new CliError('npm install failed in the new project.', `Run \`npm install\` in ${dir} and read its error.`, 'INSTALL_FAILED');
        }
    }

    const mode = flags.code ? 'code' : 'document';
    return {
        json: {
            dir, document: documentPath, mode, size: { width, height }, fps, files: written,
            ...(installed !== undefined && { installed }),
            ...(themed && { theme: { ...themed.source, name: themed.theme.name, fonts: themed.fonts, fallbacks: themed.fallbacks, assets: themed.assets } }),
        },
        text: [
            `Created a ${width}×${height} ${mode} project in ${dir}`,
            ...(themed ? [`  in the theme ${themed.theme.name} (${themed.theme.id})${themed.fallbacks.length ? `; ${themed.fallbacks.map((f) => `${f.family} set in ${f.used}`).join(', ')} until \`motionscript fonts add\` can fetch it` : ''}`] : []),
            ...written.map((f) => `  ${f}`),
            '',
            themed ? 'Next: read THEME.md and look at the pictures it names, copy the closest plate into video.json, then `motionscript check` and `motionscript still --at 1s`.' : 'Next: edit video.json, then `motionscript check` and `motionscript still --at 1s`.',
        ].join('\n'),
    };
}

/**
 * `--theme <id|auto|path>` (`auto` with `--tag`): the theme compiled, its fonts
 * copied into public/fonts from the machine's font cache, fetched into it first unless `--no-install`; each one that
 * cannot be had is set in its fallback, and a built-in pick is recorded for the next `auto`.
 */
async function themeProject(ctx: Context, publicDir: string): Promise<{
    theme: Theme;
    merged: Theme;
    files: Theme[];
    /** The folder the theme file is in. */
    dir: string;
    tokens: ThemeTokens;
    source: ThemeSource;
    fonts: string[];
    fallbacks: Array<{ family: string; used: string }>;
    assets: ReturnType<typeof copyThemeAssets>;
}> {
    const { flags, cwd } = ctx.inv;
    const library = loadThemes();
    const requested = flags.theme!.trim();
    const { theme, file } = requested.toLowerCase() === 'auto' ? { theme: pickAuto(library, readRecent(ctx.env), flags.tag), file: undefined } : resolveTheme(library, requested, cwd);
    const base = baseOf(theme, library, file ? [path.dirname(file)] : []);
    const merged = base ? mergeTheme(base, theme) : theme;
    compile(theme, { base }); // Refuse a broken theme before fetching its fonts.
    const familiesIn = () => new Set(Object.values(scanAssets(publicDir, { ffprobe: null }).manifest.font).map((f) => f.fontFamily));
    const before = familiesIn();
    const wanted = (merged.fonts ?? []).filter((f) => f.source === 'google').map((f) => f.family).filter((family) => !before.has(family));
    const { cached, failed } = await cacheFamilies(ctx.env, wanted, { offline: Boolean(flags['no-install']) });
    for (const family of cached) copyFamily(family, publicDir);
    for (const { family, reason } of failed) if (!flags['no-install']) ctx.io.err(`warning: ${family} could not be fetched (${reason}); its fallback stands in.`);
    const { tokens, fallbacks } = tokensFor(theme, familiesIn(), { base });
    if (!file) recordPick(ctx.env, theme.id);
    const files = file ? [theme, ...(base && !library.includes(base) ? [base] : [])] : [];
    const themeDir = file ? path.dirname(file) : THEMES_DIR;
    const baseDir = base && !library.includes(base) ? themeDir : THEMES_DIR;
    const own = new Set((theme.assets ?? []).map((a) => a.id));
    const assets = copyThemeAssets(merged, (id) => (own.has(id) ? themeDir : baseDir), publicDir);
    return { theme, merged, files, dir: themeDir, tokens, source: sourceOf(merged), fonts: cached.map((c) => c.family), fallbacks, assets };
}

/**
 * `init --component <name>`: `components/<slug>/node.tsx` in the project at `dir`, which a document names by its key.
 * With `--3d` also `<slug>.json`, a scene of its own with a stage and lights around it, since nothing 3D is seen without.
 */
function initComponent(dir: string, name: string, flags: Flags): Outcome {
    if (!name.trim()) throw new CliError('Name the component: `motionscript init --component "Fuel gauge"`.', undefined, 'INVALID_OPTION');
    const in3d = Boolean(flags['3d']), force = Boolean(flags.force);
    const { slug, key, file, existed } = scaffoldComponent(dir, name, { force, in3d });
    if (existed && !force) throw new CliError(`${file} already exists.`, 'Edit it, or pass --force to replace it with a new starter.', 'ALREADY_EXISTS');
    const created = `Created components/${slug}/node.tsx (node type "${key}")`;
    if (!in3d) {
        return {
            json: { dir, component: { slug, key, file } },
            text: [
                `${created}.`,
                '',
                `Next: add a node \`{ "type": "${key}", "props": { "width": 400, "height": 40, "fill": "#4f8cff" } }\` to the document,`,
                `animate it with \`{ "type": "levelTo", "targetId": "…", "args": { "level": 1 } }\`, then \`motionscript check\`.`,
                'For one in 3D pass --3d.',
            ].join('\n'),
        };
    }
    const scene = path.join(dir, `${slug}.json`), kept = fs.existsSync(scene) && !force;
    if (!kept) {
        const duration = numberFlag(flags.duration, 'duration') ?? 5;
        const document = starterDocument({ name, ...parseSize(flags.size), fps: numberFlag(flags.fps, 'fps') ?? 30, duration });
        document.tracks[0].clip = { kind: 'composition', ...component3dNodes(key, duration) } as typeof document.tracks[0]['clip'];
        fs.writeFileSync(scene, `${JSON.stringify(document, null, 2)}\n`);
    }
    return {
        json: { dir, component: { slug, key, file }, document: scene },
        text: [
            `${created}${kept ? '' : ` and ${slug}.json, a stage with lights to see it in`}.`,
            '',
            `Next: \`motionscript still ${slug}.json\` for the picture, \`motionscript review --component ${key}\` for its form from six sides.`,
            `To use it in another document, copy the stage and the node inside it (its \`parentId\` names the stage).`,
        ].join('\n'),
    };
}
