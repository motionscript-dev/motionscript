import fs from 'node:fs';
import path from 'node:path';
import type { Context } from '../context.js';
import { listEditors } from '../editors.js';
import type { Outcome } from '../output.js';
import { cliVersion, editorsDir } from '../paths.js';
import { DEFAULT_DOCUMENT, resolveProject, type Project } from '../project.js';

export async function doctor(ctx: Context): Promise<Outcome> {
    const { flags, cwd } = ctx.inv;
    const { probeEnvironment } = await import('@motionscript/server/doctor');
    const environment = await probeEnvironment({ ffmpegPath: flags.ffmpeg, softwareRender: flags.software });
    let project: (Pick<Project, 'root' | 'mode'> & { document: string | null }) | null = null;
    try {
        const found = resolveProject(cwd);
        project = { root: found.root, mode: found.mode, document: found.documentPath };
    } catch {
        project = null;
    }
    const editors = await listEditors({ dir: editorsDir(ctx.env) });

    const lines = [`motionscript ${cliVersion()} on ${environment.platform}`, ''];
    for (const check of environment.checks) {
        lines.push(`${check.ok ? '✓' : '✗'} ${check.id.padEnd(8)} ${check.detail}${check.ok ? '' : `  (needed for ${check.neededFor})`}`);
        if (!check.ok && check.fix) lines.push(`    fix: ${check.fix}`);
    }
    lines.push('', `Stills: ${environment.stills ? 'ready' : 'not ready'}. Video: ${environment.video ? 'ready' : 'not ready'}.`);
    lines.push(project
        ? `Project: ${project.root} (${project.mode})${project.document ? `, ${path.relative(project.root, project.document) || DEFAULT_DOCUMENT}` : ''}`
        : `Project: none here (no ${DEFAULT_DOCUMENT}); \`motionscript init\` starts one.`);
    if (editors.length === 0) lines.push('Editors: none registered.');
    for (const e of editors) {
        const state = e.running ? (e.status?.ready ? 'running, ready' : e.status ? 'running, not ready (sign in or open a workspace there)' : `running, status unknown (${e.statusError})`) : e.installed ? 'installed, not running' : e.stale ? 'not running (stale entry)' : 'not running';
        lines.push(`Editor: ${e.name}${e.version ? ` ${e.version}` : ''}: ${state}`);
    }

    return {
        json: {
            version: cliVersion(),
            ...environment,
            project,
            editors,
            editorsDir: fs.existsSync(editorsDir(ctx.env)) ? editorsDir(ctx.env) : null,
        },
        text: lines.join('\n'),
        exitCode: environment.stills ? 0 : 1,
    };
}
