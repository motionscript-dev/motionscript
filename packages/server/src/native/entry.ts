import crypto from 'node:crypto';
import fs from 'node:fs';
import { builtinModules } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type * as esbuild from 'esbuild';
import type { DataAnswers, ProjectDocument } from '@motionscript/core';
import { EngineError } from '../errors.js';

/** What a project entry may export (or a host passes as `project`). Only these are read. */
export interface ProjectModule {
    /** What a request that brings no document renders. */
    default?: ProjectDocument;
    /** Components as an array or a record naming each key. */
    nodes?: Record<string, unknown> | readonly unknown[];
    shaders?: Record<string, unknown>;
    /** Where a kit's hosted data comes from here, by collection. */
    data?: DataAnswers;
}

const BUILTINS = new Set([...builtinModules, ...builtinModules.map((m) => `node:${m}`)]);

/**
 * Bundles the entry's own files (TypeScript, `tsconfig` paths) and imports
 * the result. Every package it imports stays external, at the file it resolves
 * to **from the project**: the entry and this engine must share one
 * `@motionscript/core`, or the scene builder's `instanceof` checks fail
 * silently, and a package imported by absolute path is the same module
 * whichever directory the bundle lands in.
 */
export async function loadProject(options: { entry: string; projectRoot: string; cacheDir?: string }): Promise<ProjectModule> {
    const entry = path.resolve(options.entry);
    const root = path.resolve(options.projectRoot);
    if (!fs.existsSync(entry)) {
        throw new EngineError(
            'PROJECT_NOT_FOUND',
            `No project entry at ${entry}. \`createServerEngine\` renders a project entry: a module exporting the nodes and shaders its documents name.`,
        );
    }
    const cacheDir = options.cacheDir ?? path.join(path.dirname(entry), '..', 'node_modules', '.cache', 'motionscript');
    let result: esbuild.BuildResult;
    try {
        result = await (await import('esbuild')).build({
            entryPoints: [entry],
            bundle: true,
            write: false,
            format: 'esm',
            platform: 'node',
            target: 'node22',
            // As the page bundle does: `sideEffects: false` honoured leaves a module the entry shares with the engine unstarted (evanw/esbuild#1490).
            ignoreAnnotations: true,
            plugins: [externalPackages(root)],
            logLevel: 'silent',
        });
    } catch (cause) {
        throw new EngineError('START_FAILED', `The project entry failed to build: ${(cause as Error).message}`, { cause });
    }
    const code = result.outputFiles?.[0]?.text;
    if (!code) throw new EngineError('START_FAILED', 'esbuild produced no output for the project entry.');
    // Content-addressed, so an edited entry is a new module rather than Node's cached one.
    const file = path.join(cacheDir, `node-${crypto.createHash('sha256').update(code).digest('hex').slice(0, 16)}.mjs`);
    if (!fs.existsSync(file)) {
        fs.mkdirSync(cacheDir, { recursive: true });
        fs.writeFileSync(file, code);
    }
    try {
        return (await import(pathToFileURL(file).href)) as ProjectModule;
    } catch (cause) {
        throw new EngineError('START_FAILED', `The project entry failed to load: ${(cause as Error).stack ?? cause}`, { cause });
    }
}

/** A bare import is the project's own source (a `tsconfig` path alias) when it resolves inside the project and outside any `node_modules`; anything else is a package, workspace symlinks included. */
function externalPackages(root: string): esbuild.Plugin {
    return {
        name: 'motion-script:external-packages',
        setup(build) {
            build.onResolve({ filter: /^[^./]/ }, async (args) => {
                if (BUILTINS.has(args.path) || args.pluginData?.resolving || path.isAbsolute(args.path)) return undefined;
                const resolved = await build.resolve(args.path, { kind: args.kind, resolveDir: args.resolveDir, importer: args.importer, pluginData: { resolving: true } });
                if (resolved.errors.length > 0) return { errors: resolved.errors };
                const own = !path.relative(root, resolved.path).startsWith('..') && !resolved.path.split(path.sep).includes('node_modules');
                if (own) return { path: resolved.path };
                return { path: pathToFileURL(resolved.path).href, external: true };
            });
        },
    };
}
