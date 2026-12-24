import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { MotionScriptServerEngine, ServerEngineOptions } from '@motionscript/server';
import { declareComponentAssets, registerComponents, scanComponents, type RegisteredComponents } from './components.js';
import { useBioData } from './bio-data.js';
import { useGeoData } from './geo-data.js';
import { DEFAULT_FAMILY, scanAssets, type ScannedAssets } from './manifest.js';
import type { CachedFamily } from './font-cache.js';
import { CliError } from './output.js';
import { cliVersion } from './paths.js';

export const DEFAULT_DOCUMENT = 'video.json';

/**
 * `document`: a folder holding a document and its `public/` assets, rendered by this package's own engine with every
 * kit. `code`: a package depending on `@motionscript/server`, whose entry (`src/project.ts`) adds node types of its
 * own; it is rendered by the project's engine, never this package's, because a node built on a second copy of core
 * is not an instance of the first copy's classes and draws as a bare placeholder.
 */
export type ProjectMode = 'document' | 'code';

export interface Project {
    root: string;
    mode: ProjectMode;
    /** The document a command acts on; `null` in a code project that renders its entry's default. */
    documentPath: string | null;
    publicDir: string;
}

export function resolveProject(cwd: string, file?: string): Project {
    const documentPath = file ? path.resolve(cwd, file) : null;
    const start = documentPath ? path.dirname(documentPath) : path.resolve(cwd);
    const codeRoot = findCodeRoot(start);
    const root = codeRoot ?? plateRoot(start) ?? start;
    const mode: ProjectMode = codeRoot ? 'code' : 'document';
    let doc = documentPath;
    if (!doc) {
        const candidate = path.join(root, DEFAULT_DOCUMENT);
        if (fs.existsSync(candidate)) doc = candidate;
        else if (mode === 'document') {
            throw new CliError(`No ${DEFAULT_DOCUMENT} in ${root}.`, 'Run `motionscript init` to start one, or name the document: `motionscript check path/to/video.json`.', 'NO_DOCUMENT');
        }
    }
    if (doc && !fs.existsSync(doc)) throw new CliError(`${doc} does not exist.`, undefined, 'NO_DOCUMENT');
    return { root, mode, documentPath: doc, publicDir: path.join(root, 'public') };
}

/** The project a theme's plate stands in: a document in `themes/<id>/` renders with the fonts and assets of the project around it. */
function plateRoot(start: string): string | null {
    const themes = path.dirname(start);
    return path.basename(themes) === 'themes' && fs.existsSync(path.join(themes, '..', 'public')) ? path.dirname(themes) : null;
}

/** The nearest folder at or above `start` whose package.json depends on `@motionscript/server`. */
function findCodeRoot(start: string): string | null {
    for (let dir = start; ; dir = path.dirname(dir)) {
        const pkg = path.join(dir, 'package.json');
        if (fs.existsSync(pkg)) {
            try {
                const json = JSON.parse(fs.readFileSync(pkg, 'utf8')) as Record<string, Record<string, string> | undefined>;
                if (json.dependencies?.['@motionscript/server'] || json.devDependencies?.['@motionscript/server']) return dir;
            } catch {
                // A broken package.json is not a code project; the document path is still usable.
            }
        }
        if (path.dirname(dir) === dir) return null;
    }
}

export function readDocument(documentPath: string): unknown {
    const text = fs.readFileSync(documentPath, 'utf8');
    try {
        return JSON.parse(text) as unknown;
    } catch (err) {
        throw new CliError(`${path.basename(documentPath)} is not JSON: ${(err as Error).message}`, 'Fix the JSON syntax, then run `motionscript check` again.', 'INVALID_DOCUMENT');
    }
}

export interface EngineOptions {
    /** wgpu's software adapter (lavapipe, WARP) instead of the GPU. */
    software?: boolean;
    ffmpegPath?: string;
    onMessage?: (message: { type: string; text: string }) => void;
    /** Families from the machine's font cache to serve beside the project's own (`still --theme`). */
    fontCache?: CachedFamily[];
}

export interface OpenedEngine {
    engine: MotionScriptServerEngine;
    assets: ScannedAssets;
    /** Set when a code project's engine is not this package's version. */
    versionWarning?: string;
    /** The project's `components/`: what was found, the key each registered under, and what failed. */
    components: RegisteredComponents;
}

/** The engine that renders `project`, with every file in `public/` declared and the bundled faces served. */
export async function openEngine(project: Project, options: EngineOptions = {}): Promise<OpenedEngine> {
    const ffprobe = findFfprobe(options.ffmpegPath);
    const assets = scanAssets(project.publicDir, { ffprobe, fontCache: options.fontCache });
    const base: ServerEngineOptions = {
        projectRoot: project.root,
        assetsDir: project.publicDir,
        manifest: assets.manifest,
        serve: assets.serve,
        softwareRender: options.software,
        ffmpegPath: options.ffmpegPath,
        onMessage: options.onMessage,
    };
    if (project.mode === 'document') {
        const [{ createServerEngine }, { setHostTextFamily }, { KIT_NODES }] = await Promise.all([
            import('@motionscript/server'),
            import('@motionscript/core/component'),
            import('./kits.js'),
        ]);
        setHostTextFamily(DEFAULT_FAMILY);
        await Promise.all([useBioData(project.publicDir), useGeoData(project.publicDir)]);
        const found = scanComponents(project.root);
        const unusable = declareComponentAssets(found, assets, ffprobe);
        const dynamicNodes = found.length > 0 ? { modules: (await import('./node-modules.js')).NODE_MODULES } : undefined;
        const engine = createServerEngine({ ...base, project: { nodes: KIT_NODES }, ...(dynamicNodes && { dynamicNodes }) });
        try {
            const components = await registerComponents(engine, found, path.join(project.root, '.motionscript', 'cache', 'components'));
            components.issues.push(...unusable);
            return { engine, assets, components };
        } catch (error) {
            await engine.close();
            throw error;
        }
    }
    const require = createRequire(path.join(project.root, 'package.json'));
    let serverEntry: string;
    let componentEntry: string;
    try {
        serverEntry = require.resolve('@motionscript/server');
        componentEntry = require.resolve('@motionscript/core/component');
    } catch {
        throw new CliError(`${project.root} depends on @motionscript/server, but it is not installed.`, 'Run `npm install` in the project.', 'NOT_INSTALLED');
    }
    const server = await import(pathToFileURL(serverEntry).href) as typeof import('@motionscript/server');
    const component = await import(pathToFileURL(componentEntry).href) as typeof import('@motionscript/core/component');
    component.setHostTextFamily(DEFAULT_FAMILY);
    const installed = installedVersion(require, '@motionscript/server');
    const versionWarning = installed && installed !== cliVersion()
        ? `This project's engine is ${installed}; this command is ${cliVersion()}. Run it with the project's version: \`npx @motionscript/cli@${installed} …\`.`
        : undefined;
    const found = scanComponents(project.root);
    const components: RegisteredComponents = {
        found: [],
        keys: new Map(),
        issues: found.length > 0
            ? [{ severity: 'warning', path: 'components', message: 'A code project names its node types in src/project.ts; components/ is read only in a document project.', fix: 'Import each component in src/project.ts and add it to `nodes`.' }]
            : [],
    };
    return { engine: server.createServerEngine(base), assets, versionWarning, components };
}

function installedVersion(require: NodeJS.Require, name: string): string | null {
    try {
        const json = JSON.parse(fs.readFileSync(require.resolve(`${name}/package.json`), 'utf8')) as { version?: string };
        return json.version ?? null;
    } catch {
        return null;
    }
}

/** ffprobe beside `ffmpegPath`, else on PATH; `null` when none runs. */
export function findFfprobe(ffmpegPath?: string): string | null {
    const candidate = ffmpegPath && path.isAbsolute(ffmpegPath)
        ? path.join(path.dirname(ffmpegPath), process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe')
        : 'ffprobe';
    return runs(candidate) ? candidate : null;
}

function runs(command: string): boolean {
    const result = spawnSync(command, ['-version'], { stdio: 'ignore' });
    return !result.error && result.status === 0;
}
