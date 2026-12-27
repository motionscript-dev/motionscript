/**
 * One component file (or pasted code) as a page a browser can open: bundled with the project's own React and
 * components, styled by its own Tailwind setup.
 */
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, extname, isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build, type Plugin } from 'esbuild';
import { compile } from 'tailwindcss';
import { stockTheme } from './theme.js';

export interface BundleOptions {
    /** A `.tsx` or `.jsx` file. */
    file?: string;
    /** Or the source itself, resolved as though it sat in `resolveDir`. */
    code?: string;
    /** Where `code`'s imports resolve from. Defaults to the working directory. */
    resolveDir?: string;
    /** The global stylesheets. Found in the usual places when omitted. */
    css?: string[];
    /** The stylesheet source itself, used after `css`. */
    cssCode?: string;
    /** Which export to render; the default export, else the first function, when omitted. */
    component?: string;
}

export interface Bundle {
    html: string;
    /** Folders whose files the page may ask for by absolute path (the project's `public/`). */
    roots: string[];
    warnings: string[];
}

const STYLESHEETS = ['src/app/globals.css', 'app/globals.css', 'src/index.css', 'src/globals.css', 'src/styles/globals.css', 'styles/globals.css', 'src/app.css', 'app.css'];
const MIME: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.gif': 'image/gif', '.webp': 'image/webp', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf' };

/** The Next.js modules a component leans on, as their plain HTML equivalents. */
const SHIMS: Record<string, string> = {
    'next/link': `import * as React from 'react'; export default React.forwardRef(({ href, prefetch, replace, scroll, ...props }, ref) => React.createElement('a', { ...props, ref, href: typeof href === 'string' ? href : href?.pathname }));`,
    'next/image': `import * as React from 'react'; export default React.forwardRef(({ src, fill, priority, quality, placeholder, blurDataURL, loader, unoptimized, style, ...props }, ref) => React.createElement('img', { ...props, ref, src: typeof src === 'string' ? src : src?.src ?? src?.default, style: fill ? { position: 'absolute', inset: 0, width: '100%', height: '100%', ...style } : style }));`,
    'next/navigation': `const noop = () => {}; export const useRouter = () => ({ push: noop, replace: noop, back: noop, forward: noop, refresh: noop, prefetch: noop }); export const usePathname = () => '/'; export const useSearchParams = () => new URLSearchParams(); export const useParams = () => ({}); export const redirect = noop; export const notFound = noop;`,
};

const projectOf = (from: string): string => {
    for (let dir = from; ; dir = dirname(dir)) {
        if (existsSync(join(dir, 'package.json'))) return dir;
        if (dirname(dir) === dir) return from;
    }
};

/** A stylesheet named by an `@import`: a path, or a package's `style` export. */
export function resolveStylesheet(id: string, base: string): string | null {
    if (id.startsWith('.') || isAbsolute(id)) {
        const path = resolve(base, id);
        return existsSync(path) ? path : null;
    }
    const parts = id.split('/');
    const name = parts.splice(0, id.startsWith('@') ? 2 : 1).join('/');
    const sub = parts.join('/');
    for (let dir = base; ; dir = dirname(dir)) {
        const root = join(dir, 'node_modules', name);
        if (existsSync(join(root, 'package.json'))) {
            const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
            const entry = manifest.exports?.[sub ? `./${sub}` : '.'];
            const target = typeof entry === 'string' ? entry : (entry?.style ?? entry?.default);
            const candidates = [typeof target === 'string' && target.endsWith('.css') ? target : null, sub && sub.endsWith('.css') ? sub : null, sub ? `${sub}.css` : null, sub ? null : (manifest.style ?? 'index.css')];
            const found = candidates.find((c) => c && existsSync(join(root, c)));
            return found ? join(root, found) : null;
        }
        if (dirname(dir) === dir) return null;
    }
}

/** A stylesheet's text with its relative `url()`s carried inside it, so it works from any page. */
function inlined(path: string): string {
    return readFileSync(path, 'utf8').replace(/url\(\s*(["']?)(?!data:|https?:|#|\/)([^"')]+)\1\s*\)/g, (whole, _q, url: string) => {
        const file = resolve(dirname(path), url.split(/[?#]/)[0]);
        const type = MIME[extname(file).toLowerCase()];
        return type && existsSync(file) ? `url("data:${type};base64,${readFileSync(file).toString('base64')}")` : whole;
    });
}

/** Every token that could be a utility class. Tailwind ignores the ones that are not. */
export const candidatesIn = (source: string): string[] => [...new Set([...source.split(/[\s"`]+/), ...source.split(/[\s"'`]+/)])].filter((c) => c.length > 1 && c.length < 200);

async function stylesheet(project: string, files: string[], extra: string, scripts: string, warnings: string[]): Promise<string> {
    let entry = [...files.map((f) => `@import "${f.replace(/\\/g, '/')}";`), extra].join('\n').trim();
    if (!entry) {
        const extras = ['tw-animate-css', 'shadcn/tailwind.css'].filter((id) => resolveStylesheet(id, project));
        entry = stockTheme(extras);
        warnings.push("No global stylesheet found, so shadcn's stock theme is used. Pass --css to use the project's.");
    }
    const all = [extra, ...files.map((f) => readFileSync(f, 'utf8'))].join('\n');
    if (/@tailwind\s+(base|components|utilities)/.test(all)) {
        const config = ['js', 'cjs', 'mjs', 'ts'].map((e) => join(project, `tailwind.config.${e}`)).find(existsSync);
        entry = `@import "tailwindcss";\n${config ? `@config "${config.replace(/\\/g, '/')}";\n` : ''}${[...files.map(inlined), extra].join('\n').replace(/@tailwind\s+[\w-]+;/g, '')}`;
    }
    const compiler = await compile(entry, {
        base: project,
        loadStylesheet: async (id, base) => {
            const path = resolveStylesheet(id, base) ?? (id === 'tailwindcss' ? createRequire(import.meta.url).resolve('tailwindcss/index.css') : null);
            if (!path) {
                warnings.push(`The stylesheet "${id}" could not be found and is left out.`);
                return { path: id, base, content: '' };
            }
            return { path, base: dirname(path), content: inlined(path) };
        },
        loadModule: async (id, base) => {
            // Tailwind plugins and configs are the project's own code, TypeScript included.
            const path = isAbsolute(id) || id.startsWith('.') ? resolve(base, id) : createRequire(join(base, 'package.json')).resolve(id);
            const out = await build({ entryPoints: [path], bundle: true, write: false, platform: 'node', format: 'esm', logLevel: 'silent', banner: { js: `import { createRequire } from 'node:module'; const require = createRequire(${JSON.stringify(pathToFileURL(path).href)});` } });
            const module = await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].contents).toString('base64')}`);
            return { path, base: dirname(path), module: module.default ?? module };
        },
    });
    return compiler.build(candidatesIn(scripts));
}

export async function bundlePage(options: BundleOptions): Promise<Bundle> {
    const file = options.file ? resolve(options.file) : null;
    if (!file && !options.code) throw new Error('Give a file or code to bundle.');
    const resolveDir = file ? dirname(file) : resolve(options.resolveDir ?? '.');
    const project = projectOf(resolveDir);
    const warnings: string[] = [];
    const imported: string[] = [];
    const source = file ? file.replace(/\\/g, '/') : 'ui-import:code';

    const plugin: Plugin = {
        name: 'ui-import',
        setup(b) {
            b.onResolve({ filter: /^next\/(link|image|navigation)$/ }, (a) => ({ path: a.path, namespace: 'shim' }));
            b.onLoad({ filter: /.*/, namespace: 'shim' }, (a) => ({ contents: SHIMS[a.path], loader: 'js', resolveDir }));
            b.onResolve({ filter: /^ui-import:code$/ }, () => ({ path: 'code', namespace: 'code' }));
            b.onLoad({ filter: /.*/, namespace: 'code' }, () => ({ contents: options.code!, loader: 'tsx', resolveDir }));
            // Global stylesheets go through Tailwind rather than esbuild.
            b.onResolve({ filter: /\.css$/ }, (a) => {
                if (a.path.endsWith('.module.css')) return;
                const alias = a.path.startsWith('@/') ? [join(project, 'src', a.path.slice(2)), join(project, a.path.slice(2))].find(existsSync) : undefined;
                const path = alias ?? resolveStylesheet(a.path, a.resolveDir);
                if (!path) return { errors: [{ text: `Could not find the stylesheet "${a.path}".` }] };
                imported.push(path);
                return { path, namespace: 'global-css' };
            });
            b.onLoad({ filter: /.*/, namespace: 'global-css' }, () => ({ contents: '', loader: 'js' }));
        },
    };

    const entry = `import * as __module from ${JSON.stringify(source)};
import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
const Component = ${options.component ? `__module[${JSON.stringify(options.component)}]` : `__module.default ?? Object.values(__module).find((v) => typeof v === 'function')`};
if (Component) createRoot(document.getElementById('root')).render(createElement(Component));`;

    let outputs;
    try {
        outputs = (
            await build({
                stdin: { contents: entry, resolveDir, loader: 'js' },
                bundle: true,
                write: false,
                outdir: join(resolveDir, '.ui-import'),
                format: 'iife',
                jsx: 'automatic',
                logLevel: 'silent',
                plugins: [plugin],
                loader: { '.png': 'dataurl', '.jpg': 'dataurl', '.jpeg': 'dataurl', '.gif': 'dataurl', '.webp': 'dataurl', '.svg': 'dataurl', '.woff': 'dataurl', '.woff2': 'dataurl', '.ttf': 'dataurl', '.module.css': 'local-css' },
                define: { 'process.env.NODE_ENV': '"production"' },
                banner: { js: 'var process = { env: {} };' },
                tsconfig: ['tsconfig.app.json', 'tsconfig.json'].map((n) => join(project, n)).find((p) => existsSync(p) && readFileSync(p, 'utf8').includes('"paths"')),
            })
        ).outputFiles;
    } catch (error) {
        const messages = (error as { errors?: Array<{ text: string }> }).errors?.map((e) => e.text).join('; ');
        throw new Error(`Could not bundle the component: ${messages ?? (error as Error).message}. Its imports resolve from ${resolveDir}, so run this inside the project that has them installed.`);
    }
    const script = outputs.find((o) => o.path.endsWith('.js'))!.text;
    const modules = outputs.filter((o) => o.path.endsWith('.css')).map((o) => o.text);

    const given = options.css?.map((f) => resolve(f));
    const found = STYLESHEETS.map((f) => join(project, f)).find(existsSync);
    const files = [...new Set(given ?? (imported.length ? imported : found ? [found] : []))];
    const css = await stylesheet(project, files, options.cssCode ?? '', script, warnings);

    return {
        html: `<!doctype html><html><head><meta charset="utf-8"><style>${[css, ...modules].join('\n')}</style></head><body><div id="root"></div><script>${script.replace(/<\/script/gi, '<\\/script')}</script></body></html>`,
        roots: [join(project, 'public')],
        warnings,
    };
}
