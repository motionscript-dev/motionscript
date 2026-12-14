import fs from 'node:fs';
import path from 'node:path';

/**
 * Which editor project a document became: `.motionscript/editor.json` beside the document. `open` updates the linked
 * project instead of importing a copy, and `pull` writes that project back. A document has one link per editor and
 * workspace (the workspace its `/status` reports), so a dev build and a release build of the same editor keep theirs
 * apart. Pass `--new` to import a fresh copy, `--into <projectId>` to link another.
 *
 * `documents` holds the link written last for each document file name, as before; `links` holds every one of them.
 * A file without `links` (written by an earlier CLI) reads as that one link.
 */
export interface EditorLink {
    editor: string;
    /** Absent when the editor reported no workspace, and in links written before workspaces were recorded. */
    workspace?: string;
    projectId: string;
    name?: string;
    updatedAt: string;
}

interface LinkFile {
    documents: Record<string, EditorLink>;
    links?: Record<string, EditorLink[]>;
}

export function linkFilePath(documentPath: string): string {
    return path.join(path.dirname(documentPath), '.motionscript', 'editor.json');
}

function readLinkFile(documentPath: string): LinkFile {
    try {
        const parsed = JSON.parse(fs.readFileSync(linkFilePath(documentPath), 'utf8')) as Partial<LinkFile>;
        return {
            documents: parsed.documents && typeof parsed.documents === 'object' ? parsed.documents : {},
            ...(parsed.links && typeof parsed.links === 'object' && { links: parsed.links }),
        };
    } catch {
        return { documents: {} };
    }
}

function isLink(value: unknown): value is EditorLink {
    const link = value as Partial<EditorLink> | null;
    return Boolean(link) && typeof link?.projectId === 'string' && typeof link.editor === 'string' && (link.workspace === undefined || typeof link.workspace === 'string');
}

/** Every link the document has; the `documents` entry wins over a listed one for the same editor and workspace. */
export function readLinks(documentPath: string): EditorLink[] {
    const file = readLinkFile(documentPath);
    const name = path.basename(documentPath);
    const listed = Array.isArray(file.links?.[name]) ? file.links[name].filter(isLink) : [];
    const latest = file.documents[name];
    return isLink(latest) ? [...listed.filter((l) => !sameKey(l, latest)), latest] : listed;
}

function sameKey(a: Pick<EditorLink, 'editor' | 'workspace'>, b: Pick<EditorLink, 'editor' | 'workspace'>): boolean {
    return a.editor === b.editor && (a.workspace ?? null) === (b.workspace ?? null);
}

/**
 * The link for this editor in this workspace. A link without a workspace (an earlier CLI's, or an editor that reported
 * none) stands for any workspace of its editor, after an exact match.
 */
export function readLink(documentPath: string, editor: string, workspace?: string | null): EditorLink | null {
    const mine = readLinks(documentPath).filter((l) => l.editor === editor);
    return mine.find((l) => (l.workspace ?? null) === (workspace ?? null))
        ?? mine.find((l) => !l.workspace || !workspace)
        ?? null;
}

/** Records the link for its editor and workspace, replacing that one (and an older link of the editor without one). */
export function writeLink(documentPath: string, link: Omit<EditorLink, 'updatedAt'>): void {
    const file = readLinkFile(documentPath);
    const name = path.basename(documentPath);
    const entry: EditorLink = { ...link, updatedAt: new Date().toISOString() };
    const kept = readLinks(documentPath).filter((l) => !(l.editor === link.editor && (sameKey(l, link) || !l.workspace)));
    file.documents[name] = entry;
    file.links = { ...file.links, [name]: [...kept, entry] };
    const target = linkFilePath(documentPath);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, `${JSON.stringify(file, null, 2)}\n`);
}
