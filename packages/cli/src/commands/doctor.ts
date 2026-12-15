import fs from 'node:fs';
import path from 'node:path';
import type { Context } from '../context.js';
import { listEditors, workspaceLabel, type EditorWorkspace } from '../editors.js';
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
        const state = e.running ? (e.status?.ready ? `running, ready, workspace ${workspaceLabel(e.status.workspace)} open` : e.status ? 'running, not ready (no workspace open there yet)' : `running, status unknown (${e.statusError})`) : e.installed ? 'installed, not running' : e.stale ? 'not running (stale entry)' : 'not running';
        lines.push(`Editor: ${e.name}${e.version ? ` ${e.version}` : ''}: ${state}`);
    }

    if (editors.some((e) => e.running || e.installed)) {
        lines.push('', 'Making it for the app? Ask the person which workspace it belongs in and have it open there before building, then `motionscript open --workspace <that workspace>` once.');
    }

    return {
        json: flags.verbose
            ? {
                version: cliVersion(),
                ...environment,
                project,
                editors,
                editorsDir: fs.existsSync(editorsDir(ctx.env)) ? editorsDir(ctx.env) : null,
            }
            : doctorSummary(environment, editors),
        text: lines.join('\n'),
        exitCode: environment.stills ? 0 : 1,
    };
}

type Environment = Awaited<ReturnType<typeof import('@motionscript/server/doctor').probeEnvironment>>;

/** `doctor --json` without `--verbose`: what an agent acts on, not the probes' full text. */
export function doctorSummary(environment: Environment, editors: ReadonlyArray<{ id: string; name: string; installed: boolean; running: boolean; status?: { ready: boolean; workspace?: EditorWorkspace | null } }>) {
    const detail = (id: string) => {
        const check = environment.checks.find((c) => c.id === id);
        return check?.ok ? check.detail.split('\n')[0] : null;
    };
    return {
        version: cliVersion(),
        ok: environment.checks.every((c) => c.ok),
        stills: environment.stills,
        video: environment.video,
        node: detail('node')?.replace(/^Node /, '') ?? null,
        gpu: detail('gpu'),
        ffmpeg: detail('ffmpeg')?.split(';')[0].replace(/^ffmpeg version /, '').replace(/ Copyright.*$/, '') ?? null,
        problems: environment.checks.filter((c) => !c.ok).map((c) => {
            const what = `${c.id} (needed for ${c.neededFor}): ${c.detail.split('\n')[0]}`;
            return { what: what.length > 300 ? `${what.slice(0, 299)}…` : what, ...(c.fix && { fix: c.fix }) };
        }),
        editors: editors.map((e) => ({
            id: e.id,
            name: e.name,
            installed: e.installed,
            running: e.running,
            ready: Boolean(e.status?.ready),
            workspace: e.status?.workspace ?? null,
        })),
    };
}
