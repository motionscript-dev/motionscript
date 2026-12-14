import { numberFlag } from '../args.js';
import type { Context } from '../context.js';
import { fetchStatus, isAlive, launchEditor, postOpen, readEditorFiles, readyEditor, waitForReady, type EditorFile, type OpenCandidate, type OpenResult } from '../editors.js';
import { readLink, writeLink } from '../links.js';
import { CliError, type Outcome } from '../output.js';
import { editorsDir } from '../paths.js';
import { withEngine } from '../session.js';
import { checkDocument, formatCheck } from './check.js';

/** The editor that takes a document: a running one that is ready, else an installed one it starts. */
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
    const ready = await readyEditor(files);
    if (ready) return { editor: ready, launched: false };
    const running = files.find((e) => e.running && isAlive(e.running.pid));
    if (running) {
        throw new CliError(`${running.name} is running but cannot take a document yet.`, `Sign in or open a workspace in ${running.name}, then run \`motionscript ${command}\` again.`, 'NOT_READY');
    }
    const installed = files.find((e) => e.launch);
    if (!installed) throw new CliError('No registered editor can be started from here.', 'Start the editor yourself, then run the command again.', 'NOT_LAUNCHABLE');
    ctx.io.err(`Starting ${installed.name}…`);
    launchEditor(installed);
    const editor = await waitForReady(installed.id, { dir, timeoutMs: (numberFlag(flags.timeout, 'timeout') ?? 60) * 1000 });
    if (!editor) {
        throw new CliError(`${installed.name} did not become ready.`, `Sign in or open a workspace in ${installed.name}, then run \`motionscript ${command}\` again.`, 'NOT_READY');
    }
    return { editor, launched: true };
}

/**
 * Hands the document to an editor. The project it became last time in this editor and workspace
 * (`.motionscript/editor.json`) is updated in place; `--into <projectId>` names another, and `--new` imports a copy.
 * Never imports a copy on its own: a linked project that is gone, or a same-named one the editor reports for an unlinked
 * document, is an error naming both ways on.
 */
export async function open(ctx: Context): Promise<Outcome> {
    const { flags } = ctx.inv;
    if (flags.new && flags.into) throw new CliError('Pass --new or --into, not both.', undefined, 'INVALID_OPTION');
    let components = 0;
    const documentPath = await withEngine(ctx, async (session) => {
        if (!session.project.documentPath) throw new CliError('There is no document to open.', 'Name one: `motionscript open path/to/video.json`.', 'NO_DOCUMENT');
        const result = await checkDocument(session);
        if (!result.ok) throw new CliError(formatCheck('The document', result), 'Fix the errors (`motionscript check`) first: an editor refuses what a render would.', 'INVALID_DOCUMENT');
        if (session.project.mode === 'code') ctx.io.err('note: an editor builds only the node types it ships; this project\'s own types will be refused.');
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
    const workspace = status?.workspace ?? null;
    const linked = readLink(documentPath, editor.id, workspace)?.projectId ?? null;
    const into = flags.new ? null : (flags.into ?? linked);

    let opened: OpenResult;
    try {
        opened = await postOpen(editor, documentPath, { into, new: Boolean(flags.new) });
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
        json: { editor: { id: editor.id, name: editor.name }, launched, document: documentPath, updated: Boolean(opened.updated), ...opened },
        text: `${verb} ${documentPath} in ${editor.name}${opened.name ? ` as "${opened.name}"` : ''}${opened.updated ? '' : ' (a new project)'}.`,
    };
}
