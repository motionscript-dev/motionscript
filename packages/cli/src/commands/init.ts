import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { numberFlag, parseSize } from '../args.js';
import { scaffoldComponent } from '../components.js';
import type { Context } from '../context.js';
import { KIT_PACKAGES } from '../kits.js';
import { CliError, type Outcome } from '../output.js';
import { cliVersion } from '../paths.js';
import { DEFAULT_DOCUMENT } from '../project.js';

export function starterDocument(options: { name: string; width: number; height: number; fps: number; duration: number }) {
    const { name, width, height, fps, duration } = options;
    return {
        formatVersion: 1,
        kind: 'project',
        name,
        fps,
        viewport: { width, height },
        tracks: [
            {
                id: 'scene-1',
                name: 'Scene 1',
                startAt: 0,
                duration,
                clip: {
                    kind: 'composition',
                    nodes: [
                        { id: '', type: 'canvas2d', parentId: null, layerOrder: 0, props: { fill: '#0f1115' } },
                        {
                            id: 'title',
                            type: 'text',
                            parentId: null,
                            layerOrder: 1,
                            props: { text: name, fontSize: Math.round(Math.min(width, height) / 10), fill: '#ffffff', opacity: 0 },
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

const PROJECT_ENTRY = `// Node types this project's documents may name: every kit, plus any component of your own.
${KIT_PACKAGES.map((pkg, i) => `import { NODES as kit${i} } from '${pkg}';`).join('\n')}

export const nodes = [${KIT_PACKAGES.map((_, i) => `...kit${i}`).join(', ')}];
`;

export async function init(ctx: Context): Promise<Outcome> {
    const { flags, positionals, cwd } = ctx.inv;
    const dir = path.resolve(cwd, positionals[0] ?? '.');
    if (flags.component !== undefined) return initComponent(dir, flags.component, Boolean(flags.force));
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
    write(documentPath, `${JSON.stringify(starterDocument({ name, width, height, fps, duration }), null, 2)}\n`);
    fs.mkdirSync(path.join(dir, 'public'), { recursive: true });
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
        json: { dir, document: documentPath, mode, size: { width, height }, fps, files: written, ...(installed !== undefined && { installed }) },
        text: [
            `Created a ${width}×${height} ${mode} project in ${dir}`,
            ...written.map((f) => `  ${f}`),
            '',
            'Next: edit video.json, then `motionscript check` and `motionscript still --at 1s`.',
        ].join('\n'),
    };
}

/** `init --component <name>`: `components/<slug>/node.tsx` in the project at `dir`, which a document names by its key. */
function initComponent(dir: string, name: string, force: boolean): Outcome {
    if (!name.trim()) throw new CliError('Name the component: `motionscript init --component "Fuel gauge"`.', undefined, 'INVALID_OPTION');
    const { slug, key, file, existed } = scaffoldComponent(dir, name, force);
    if (existed && !force) throw new CliError(`${file} already exists.`, 'Edit it, or pass --force to replace it with a new starter.', 'ALREADY_EXISTS');
    return {
        json: { dir, component: { slug, key, file } },
        text: [
            `Created components/${slug}/node.tsx (node type "${key}").`,
            '',
            `Next: add a node \`{ "type": "${key}", "props": { "width": 400, "height": 40, "fill": "#4f8cff" } }\` to the document,`,
            `animate it with \`{ "type": "levelTo", "targetId": "…", "args": { "level": 1 } }\`, then \`motionscript check\`.`,
        ].join('\n'),
    };
}
