import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { CliError } from './output.js';
import { editorsDir } from './paths.js';

/**
 * The editor connection: an editor application that can take a document publishes one file per install in
 * `<MOTIONSCRIPT_HOME>/editors/<id>.json` (mode 0600). `launch` says how to start it; `running` is present while it
 * runs and carries a token minted for that run, the URLs of its status, open and export endpoints, and its MCP surfaces.
 */
export interface EditorFile {
    protocol: 1;
    id: string;
    name: string;
    version?: string;
    launch?: { command: string; args?: string[] };
    running?: {
        pid: number;
        startedAt?: string;
        token: string;
        status: string;
        open: string;
        /** Absent from editors that cannot export (`motionscript pull`). */
        export?: string;
        mcp?: Record<string, string>;
    };
}

export interface EditorWorkspace {
    id: string;
    name?: string;
}

export interface EditorStatus {
    /** The editor can take a document now: someone is signed in, or a workspace is open. */
    ready: boolean;
    /** The workspace an `open` imports into. Editors answer `{ id, name }`; a bare id is read as one too. */
    workspace?: EditorWorkspace | null;
    project?: string | null;
    /** What it can do beyond the protocol's first version: `components` imports a project's components/. */
    features: string[];
}

/** An editor as the CLI reports it: never the token. */
export interface Editor {
    id: string;
    name: string;
    version?: string;
    file: string;
    installed: boolean;
    running: boolean;
    /** A `running` block whose process is gone: the editor quit without saying so. */
    stale: boolean;
    status?: EditorStatus;
    /** Why `status` is missing while `running` is true. */
    statusError?: string;
    mcp: string[];
}

export function readEditorFiles(dir = editorsDir()): Array<{ file: string; editor: EditorFile }> {
    if (!fs.existsSync(dir)) return [];
    const out: Array<{ file: string; editor: EditorFile }> = [];
    for (const name of fs.readdirSync(dir).filter((n) => n.endsWith('.json')).sort()) {
        const file = path.join(dir, name);
        try {
            const editor = JSON.parse(fs.readFileSync(file, 'utf8')) as EditorFile;
            if (editor && editor.protocol === 1 && typeof editor.id === 'string' && typeof editor.name === 'string') out.push({ file, editor });
        } catch {
            // A file being rewritten, or someone else's: skipped rather than failing the listing.
        }
    }
    return out;
}

export function isAlive(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch (err) {
        return (err as NodeJS.ErrnoException).code === 'EPERM';
    }
}

export async function listEditors(options: { dir?: string; probe?: boolean } = {}): Promise<Editor[]> {
    const editors: Editor[] = [];
    for (const { file, editor } of readEditorFiles(options.dir)) {
        const running = editor.running && isAlive(editor.running.pid) ? editor.running : undefined;
        const entry: Editor = {
            id: editor.id,
            name: editor.name,
            ...(editor.version && { version: editor.version }),
            file,
            installed: Boolean(editor.launch),
            running: Boolean(running),
            stale: Boolean(editor.running && !running),
            mcp: running?.mcp ? Object.keys(running.mcp) : [],
        };
        if (running && options.probe !== false) {
            try {
                entry.status = await fetchStatus(editor);
            } catch (err) {
                entry.statusError = (err as Error).message;
            }
        }
        editors.push(entry);
    }
    return editors;
}

export async function fetchStatus(editor: EditorFile, timeoutMs = 2000): Promise<EditorStatus> {
    const running = requireRunning(editor);
    const res = await fetch(running.status, { headers: { authorization: `Bearer ${running.token}` }, signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) throw new Error(`${editor.name} answered ${res.status} on its status endpoint.`);
    const json = await res.json() as Partial<EditorStatus>;
    const features = Array.isArray(json.features) ? json.features.filter((f): f is string => typeof f === 'string') : [];
    const project = json.project as unknown;
    return {
        ready: json.ready === true,
        workspace: workspaceOf(json.workspace),
        project: typeof project === 'string' ? project : typeof (project as { id?: unknown } | null)?.id === 'string' ? (project as { id: string }).id : null,
        features,
    };
}

function workspaceOf(value: unknown): EditorWorkspace | null {
    if (typeof value === 'string') return value ? { id: value } : null;
    const w = value as { id?: unknown; name?: unknown } | null;
    if (typeof w?.id !== 'string' || !w.id) return null;
    return { id: w.id, ...(typeof w.name === 'string' && { name: w.name }) };
}

/** How a workspace reads in a message: its name, else its id. */
export function workspaceLabel(workspace: EditorWorkspace | null | undefined): string {
    return workspace ? (workspace.name ? `"${workspace.name}"` : workspace.id) : 'no workspace';
}

export interface OpenResult {
    projectId?: string;
    documentId?: string;
    name?: string;
    /** True when the editor replaced the scenes of the project `into` named. */
    updated?: boolean;
}

/** A project the editor already has under the document's name, which an unlinked `open` would duplicate. */
export interface OpenCandidate {
    id: string;
    name: string;
    kind?: string;
    updatedAt?: string;
}

/** Error codes an editor answers that the CLI acts on; anything else is `OPEN_FAILED` or `EXPORT_FAILED`. */
const EDITOR_CODES = new Set(['PROJECT_NOT_FOUND', 'PROJECT_NOT_OPEN', 'NOTHING_OPEN', 'NOT_LINKED']);

async function postJson(editor: EditorFile, url: string, body: unknown, timeoutMs: number, failure: { verb: string; code: string }): Promise<Record<string, unknown>> {
    const running = requireRunning(editor);
    const res = await fetch(url, {
        method: 'POST',
        headers: { authorization: `Bearer ${running.token}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    let json: Record<string, unknown> = {};
    try {
        json = text ? JSON.parse(text) as Record<string, unknown> : {};
    } catch {
        // Reported below with the status.
    }
    if (!res.ok) {
        const message = typeof json.error === 'string' ? json.error : text.slice(0, 300) || `HTTP ${res.status}`;
        const issues = Array.isArray(json.issues) ? json.issues.filter((i): i is string => typeof i === 'string') : [];
        const listed = issues.length ? `\n${issues.slice(0, 10).map((i) => `  - ${i}`).join('\n')}${issues.length > 10 ? `\n  … and ${issues.length - 10} more` : ''}` : '';
        const code = typeof json.code === 'string' && EDITOR_CODES.has(json.code) ? json.code : failure.code;
        const details = code === 'NOT_LINKED' ? { candidates: openCandidates(json.candidates) } : undefined;
        throw new CliError(`${editor.name} could not ${failure.verb}: ${message}${listed}`, typeof json.fix === 'string' ? json.fix : undefined, code, 1, details);
    }
    return json;
}

function openCandidates(value: unknown): OpenCandidate[] {
    return (Array.isArray(value) ? value as Array<Partial<OpenCandidate> | null> : [])
        .filter((c): c is OpenCandidate => typeof c?.id === 'string' && typeof c.name === 'string')
        .map((c) => ({ id: c.id, name: c.name, ...(typeof c.kind === 'string' && { kind: c.kind }), ...(typeof c.updatedAt === 'string' && { updatedAt: c.updatedAt }) }));
}

/** `new` asks for a copy even beside a same-named project; an editor that does not know it imports one anyway. */
export async function postOpen(editor: EditorFile, documentPath: string, options: { into?: string | null; new?: boolean; document?: unknown; timeoutMs?: number } = {}): Promise<OpenResult> {
    const running = requireRunning(editor);
    const body = { path: documentPath, ...(options.into && { into: options.into }), ...(options.new && { new: true }), ...(options.document !== undefined && { document: options.document }) };
    const json = await postJson(editor, running.open, body, options.timeoutMs ?? 120_000, { verb: 'open the document', code: 'OPEN_FAILED' });
    return {
        ...(typeof json.projectId === 'string' && { projectId: json.projectId }),
        ...(typeof json.documentId === 'string' && { documentId: json.documentId }),
        ...(typeof json.name === 'string' && { name: json.name }),
        ...(json.updated === true && { updated: true }),
    };
}

export interface ExportResult {
    projectId?: string;
    name?: string;
    kind?: string;
    /** Written under `public/`, relative to it. */
    files: string[];
    /** Families the document uses that neither the CLI ships nor the project holds as files. */
    missingFonts: string[];
    /** The component folders it wrote under `components/` beside the document. */
    components: Array<{ slug: string; key: string }>;
}

/** Has the editor write its open project to `documentPath`, and the files it uses under `public/` beside it. */
export async function postExport(editor: EditorFile, documentPath: string, options: { projectId?: string | null; timeoutMs?: number } = {}): Promise<ExportResult> {
    const running = requireRunning(editor);
    const url = running.export ?? running.open.replace(/\/open$/, '/export');
    const json = await postJson(editor, url, { path: documentPath, ...(options.projectId && { projectId: options.projectId }) }, options.timeoutMs ?? 300_000, { verb: 'export the project', code: 'EXPORT_FAILED' }).catch((err: unknown) => {
        if (!running.export && err instanceof CliError && err.code === 'EXPORT_FAILED' && /\b404\b|Unknown surface/.test(err.message)) {
            throw new CliError(`${editor.name} ${editor.version ?? ''} cannot export projects.`.replace(/\s+/g, ' '), `Update ${editor.name}, then run \`motionscript pull\` again.`, 'NOT_SUPPORTED');
        }
        throw err;
    });
    const strings = (value: unknown) => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []);
    return {
        ...(typeof json.projectId === 'string' && { projectId: json.projectId }),
        ...(typeof json.name === 'string' && { name: json.name }),
        ...(typeof json.kind === 'string' && { kind: json.kind }),
        files: strings(json.files),
        missingFonts: strings(json.missingFonts),
        components: (Array.isArray(json.components) ? json.components as unknown[] : [])
            .filter((c): c is { slug: string; key: string } => typeof (c as { slug?: unknown })?.slug === 'string' && typeof (c as { key?: unknown })?.key === 'string')
            .map(({ slug, key }) => ({ slug, key })),
    };
}

/** Every running editor that says it is ready, with what it said. */
export async function readyEditors(files: readonly EditorFile[]): Promise<Array<{ editor: EditorFile; status: EditorStatus }>> {
    const ready: Array<{ editor: EditorFile; status: EditorStatus }> = [];
    for (const editor of files.filter((e) => e.running && isAlive(e.running.pid))) {
        try {
            const status = await fetchStatus(editor);
            if (status.ready) ready.push({ editor, status });
        } catch {
            // Try the next one.
        }
    }
    return ready;
}

/** The first running editor that says it is ready, or `null`. */
export async function readyEditor(files: readonly EditorFile[]): Promise<EditorFile | null> {
    return (await readyEditors(files))[0]?.editor ?? null;
}

/** Starts an installed editor, detached: it outlives this command. */
export function launchEditor(editor: EditorFile): void {
    if (!editor.launch) throw new CliError(`${editor.name} has no launch command in its editor file.`, `Start ${editor.name} yourself, then run the command again.`, 'NOT_LAUNCHABLE');
    const child = spawn(editor.launch.command, editor.launch.args ?? [], { detached: true, stdio: 'ignore' });
    child.on('error', () => undefined);
    child.unref();
}

/** Re-reads the editor's file until it runs and is ready, or `timeoutMs` passes. */
export async function waitForReady(id: string, options: { dir?: string; timeoutMs?: number; intervalMs?: number } = {}): Promise<EditorFile | null> {
    const deadline = Date.now() + (options.timeoutMs ?? 60_000);
    while (Date.now() < deadline) {
        const found = readEditorFiles(options.dir).find(({ editor }) => editor.id === id)?.editor;
        if (found?.running && isAlive(found.running.pid)) {
            try {
                if ((await fetchStatus(found)).ready) return found;
            } catch {
                // Still starting.
            }
        }
        await new Promise((resolve) => setTimeout(resolve, options.intervalMs ?? 1000));
    }
    return null;
}

function requireRunning(editor: EditorFile): NonNullable<EditorFile['running']> {
    if (!editor.running) throw new CliError(`${editor.name} is not running.`, undefined, 'NOT_RUNNING');
    return editor.running;
}
