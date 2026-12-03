import { numberFlag } from '../args.js';
import type { Context } from '../context.js';
import { fetchStatus, isAlive, launchEditor, postOpen, readEditorFiles, waitForReady, type EditorFile } from '../editors.js';
import { CliError, type Outcome } from '../output.js';
import { editorsDir } from '../paths.js';
import { withEngine } from '../session.js';
import { checkDocument, formatCheck } from './check.js';

/** Hands the document to an editor as a new project: a running one that is ready, else one it starts. */
export async function open(ctx: Context): Promise<Outcome> {
    const { flags } = ctx.inv;
    const dir = editorsDir(ctx.env);
    const documentPath = await withEngine(ctx, async (session) => {
        if (!session.project.documentPath) throw new CliError('There is no document to open.', 'Name one: `motionscript open path/to/video.json`.', 'NO_DOCUMENT');
        const result = await checkDocument(session);
        if (!result.ok) throw new CliError(formatCheck('The document', result), 'Fix the errors (`motionscript check`) first: an editor refuses what a render would.', 'INVALID_DOCUMENT');
        if (session.project.mode === 'code') ctx.io.err('note: an editor builds only the node types it ships; this project\'s own types will be refused.');
        return session.project.documentPath;
    });

    const files = readEditorFiles(dir).map((f) => f.editor).filter((e) => !flags.editor || e.id === flags.editor);
    if (files.length === 0) {
        throw new CliError(
            flags.editor ? `No editor "${flags.editor}" is registered.` : 'No editor that can open documents is installed.',
            'Keep working with the CLI: `motionscript render` makes the video file.',
            'NO_EDITOR',
        );
    }
    let editor: EditorFile | null = null;
    let launched = false;
    for (const candidate of files.filter((e) => e.running && isAlive(e.running.pid))) {
        try {
            if ((await fetchStatus(candidate)).ready) {
                editor = candidate;
                break;
            }
        } catch {
            // Try the next one.
        }
    }
    if (!editor) {
        const running = files.find((e) => e.running && isAlive(e.running.pid));
        if (running) {
            throw new CliError(`${running.name} is running but cannot take a document yet.`, `Sign in or open a workspace in ${running.name}, then run \`motionscript open\` again.`, 'NOT_READY');
        }
        const installed = files.find((e) => e.launch);
        if (!installed) throw new CliError('No registered editor can be started from here.', 'Start the editor yourself, then run the command again.', 'NOT_LAUNCHABLE');
        ctx.io.err(`Starting ${installed.name}…`);
        launchEditor(installed);
        launched = true;
        editor = await waitForReady(installed.id, { dir, timeoutMs: (numberFlag(flags.timeout, 'timeout') ?? 60) * 1000 });
        if (!editor) {
            throw new CliError(`${installed.name} did not become ready.`, `Sign in or open a workspace in ${installed.name}, then run \`motionscript open\` again.`, 'NOT_READY');
        }
    }
    const opened = await postOpen(editor, documentPath);
    return {
        json: { editor: { id: editor.id, name: editor.name }, launched, document: documentPath, ...opened },
        text: `Opened ${documentPath} in ${editor.name}${opened.name ? ` as "${opened.name}"` : ''}.`,
    };
}
