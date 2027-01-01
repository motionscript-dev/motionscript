import { numberFlag } from '../args.js';
import type { Context } from '../context.js';
import fs from 'node:fs';
import path from 'node:path';
import { fetchStatus, isAlive, launchEditor, postOpen, readEditorFiles, readyEditors, waitForReady, workspaceLabel, type EditorFile, type EditorWorkspace, type OpenCandidate, type OpenResult } from '../editors.js';
import { readLink, writeLink } from '../links.js';
import { CliError, type Outcome } from '../output.js';
import { readDocument } from '../project.js';
import { editorsDir } from '../paths.js';
import { withEngine } from '../session.js';
import { withShaderFiles } from '../shader-files.js';
import { checkDocument, formatCheck, type CheckIssue } from './check.js';

/** What `--workspace` names: a workspace folder (by the id in its workspace.json), or a workspace's id or name. */
export interface WantedWorkspace {
    id: string;
    /** Absent for a folder, which names exactly one workspace. */
    name?: string;
    label: string;
}

export function wantedWorkspace(value: string, cwd: string): WantedWorkspace {
    const folder = path.resolve(cwd, value);
    const file = path.join(folder, 'workspace.json');
    if (fs.existsSync(file)) {
        try {
            const json = JSON.parse(fs.readFileSync(file, 'utf8')) as { id?: unknown; name?: unknown };
            if (typeof json.id === 'string') {
                const named = typeof json.name === 'string' ? ` ("${json.name}")` : '';
                return { id: json.id, label: `the workspace at ${folder}${named}` };
            }
        } catch {
            // Not a workspace folder after all: read as a name.
        }
        throw new CliError(`${file} names no workspace id.`, 'Pass the workspace folder Motionscript made, or its id or name.', 'INVALID_OPTION');
    }
    return { id: value, name: value, label: `"${value}"` };
}

export function isWantedWorkspace(workspace: EditorWorkspace | null | undefined, wanted: WantedWorkspace): boolean {
    if (!workspace) return false;
    if (wanted.id && workspace.id === wanted.id) return true;
    return Boolean(wanted.name && workspace.name?.toLowerCase() === wanted.name.toLowerCase());
}

function wrongWorkspace(editor: EditorFile, open: EditorWorkspace | null | undefined, wanted: WantedWorkspace, command: string): CliError {
    return new CliError(
        `${editor.name} has ${workspaceLabel(open)} open, not ${wanted.label}; nothing was imported.`,
        `Ask the person to open ${wanted.label} in ${editor.name}, then run \`motionscript ${command}\` again.`,
        'WRONG_WORKSPACE',
        1,
        { workspace: open ?? null },
    );
}

/**
 * The editor that takes a document: a running one that is ready (with `--workspace`, the one that has that
 * workspace open), else an installed one it starts.
 */
export async function editorForDocument(ctx: Context, command: string): Promise<{ editor: EditorFile; launched: boolean }> {
    const { flags } = ctx.inv;
    const dir = editorsDir(ctx.env);
    const files = readEditorFiles(dir).map((f) => f.editor).filter((e) => !flags.editor || e.id === flags.editor);
    if (files.length === 0) {
        throw new CliError(
            flags.editor ? `No editor "${flags.editor}" is registered.` : 'No editor that can open documents is installed.',
            'Keep working with the CLI: `motionscript render` makes the video file.',
            'NO_EDITOR',
        );
    }
    const wanted = typeof flags.workspace === 'string' ? wantedWorkspace(flags.workspace, ctx.inv.cwd) : null;
    const ready = await readyEditors(files);
    const fit = wanted ? ready.find((r) => isWantedWorkspace(r.status.workspace, wanted)) : ready[0];
    if (fit) return { editor: fit.editor, launched: false };
    if (wanted && ready[0]) throw wrongWorkspace(ready[0].editor, ready[0].status.workspace, wanted, command);
    const running = files.find((e) => e.running && isAlive(e.running.pid));
    if (running) {
        throw new CliError(
            `${running.name} is running but has no workspace open, so it cannot take a document yet.`,
            `Ask the person to sign in and open ${wanted?.label ?? 'the workspace this belongs in'} in ${running.name}, then run \`motionscript ${command}\` again.`,
            'NOT_READY',
        );
    }
    const installed = files.find((e) => e.launch);
    if (!installed) throw new CliError('No registered editor can be started from here.', 'Start the editor yourself, then run the command again.', 'NOT_LAUNCHABLE');
    ctx.io.err(`Starting ${installed.name}…`);
    launchEditor(installed);
    const editor = await waitForReady(installed.id, { dir, timeoutMs: (numberFlag(flags.timeout, 'timeout') ?? 60) * 1000 });
    if (!editor) {
        throw new CliError(`${installed.name} did not become ready.`, `Ask the person to sign in and open ${wanted?.label ?? 'the workspace this belongs in'} in ${installed.name}, then run \`motionscript ${command}\` again.`, 'NOT_READY');
    }
    if (wanted) {
        const open = (await fetchStatus(editor).catch(() => null))?.workspace;
        if (!isWantedWorkspace(open, wanted)) throw wrongWorkspace(editor, open, wanted, command);
    }
    return { editor, launched: true };
}

/**
 * Hands the document to an editor. The project it became last time in this editor and workspace
 * (`.motionscript/editor.json`) is updated in place; `--into <projectId>` (or a document id) names another, and
 * `--new` imports a copy. `--workspace` refuses an editor with another workspace open.
 * Never imports a copy on its own: a linked project that is gone, or a same-named one the editor reports for an unlinked
 * document, is an error naming both ways on.
 */
export async function open(ctx: Context): Promise<Outcome> {
    const { flags } = ctx.inv;
    if (flags.new && flags.into) throw new CliError('Pass --new or --into, not both.', undefined, 'INVALID_OPTION');
    let components = 0;
    /** The document with its shader files' text in, where it names any: the one on disk has only their names. */
    let whole: unknown;
    let warnings: CheckIssue[] = [];
    const documentPath = await withEngine(ctx, async (session) => {
        if (!session.project.documentPath) throw new CliError('There is no document to open.', 'Name one: `motionscript open path/to/video.json`.', 'NO_DOCUMENT');
        const result = await checkDocument(session);
        if (!result.ok) throw new CliError(formatCheck('The document', result), 'Fix the errors (`motionscript check`) first: an editor refuses what a render would.', 'INVALID_DOCUMENT');
        warnings = result.issues;
        if (warnings.length > 0) ctx.io.err(formatCheck('The document', result));
        if (session.project.mode === 'code') ctx.io.err('note: an editor builds only the node types it ships; this project\'s own types will be refused.');
        // The editor reads the file itself, so a document that only names its theme gets it written in first.
        const written = readDocument(session.project.documentPath) as { theme?: unknown };
        if (written.theme === undefined && (session.document as { theme?: unknown }).theme !== undefined) {
            fs.writeFileSync(session.project.documentPath, `${JSON.stringify({ ...written, theme: (session.document as { theme?: unknown }).theme }, null, 2)}\n`);
        }
        if (withShaderFiles(written, session.project.root).files.length > 0) whole = session.document;
        components = session.opened.components.found.length;
        return session.project.documentPath;
    });

    const { editor, launched } = await editorForDocument(ctx, 'open');
    const status = await fetchStatus(editor).catch(() => null);
    // Refused before anything is posted: an editor without components would import the rest as a broken copy.
    if (components > 0 && !status?.features.includes('components')) {
        throw new CliError(
            `${editor.name} ${editor.version ?? ''} can't import this project's components.`.replace(/\s+/g, ' '),
            `Update ${editor.name}, or remove components/ to open the rest.`,
            'NOT_SUPPORTED',
        );
    }
    if (whole !== undefined && !status?.features.includes('document')) {
        throw new CliError(
            `${editor.name} ${editor.version ?? ''} can't open a document that names shader files.`.replace(/\s+/g, ' '),
            `Update ${editor.name}, or put each shader in the document as \`source\`.`,
            'NOT_SUPPORTED',
        );
    }
    const workspace = status?.workspace?.id ?? null;
    const linked = readLink(documentPath, editor.id, workspace)?.projectId ?? null;
    const into = flags.new ? null : (flags.into ?? linked);

    let opened: OpenResult;
    try {
        opened = await postOpen(editor, documentPath, { into, new: Boolean(flags.new), document: whole });
    } catch (err) {
        if (!(err instanceof CliError)) throw err;
        if (err.code === 'PROJECT_NOT_FOUND' && linked && !flags.into) {
            throw new CliError(
                `The project this document is linked to (${linked}) is not in ${editor.name}'s open workspace; nothing was imported.`,
                'Run `motionscript open --into <projectId>` to update another project (the editor\'s project_list tool lists them), or `motionscript open --new` to import a new copy.',
                'LINK_GONE',
                1,
                { projectId: linked },
            );
        }
        if (err.code === 'NOT_LINKED') {
            const candidates = (err.details?.candidates ?? []) as OpenCandidate[];
            const listed = candidates.map((c) => {
                const about = [c.kind, c.updatedAt && `updated ${c.updatedAt}`].filter(Boolean).join(', ');
                return `\n  - ${c.id} "${c.name}"${about ? ` (${about})` : ''}`;
            });
            throw new CliError(
                `${editor.name} already has ${candidates.length > 1 ? `${candidates.length} projects` : 'a project'} named like this document, which is linked to none; nothing was imported.${listed.join('')}`,
                'Run `motionscript open --into <projectId>` with one of the candidates\' ids to update it, or `motionscript open --new` to import a separate copy.',
                'NOT_LINKED',
                1,
                { candidates },
            );
        }
        throw err;
    }
    if (into && !opened.updated) {
        ctx.io.err(`note: ${editor.name} ${editor.version ?? ''} cannot update a project in place, so this is a new copy. Update ${editor.name} to stop the duplicates.`.replace(/\s+/g, ' '));
    }
    if (opened.projectId) writeLink(documentPath, { editor: editor.id, ...(workspace && { workspace }), projectId: opened.projectId, ...(opened.name && { name: opened.name }) });

    const verb = opened.updated ? 'Updated' : 'Opened';
    return {
        json: { editor: { id: editor.id, name: editor.name }, launched, document: documentPath, updated: Boolean(opened.updated), ...opened, ...(warnings.length > 0 && { warnings }) },
        text: `${verb} ${documentPath} in ${editor.name}${opened.name ? ` as "${opened.name}"` : ''}${opened.updated ? '' : ' (a new project)'}.`,
    };
}
