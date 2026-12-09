import fs from 'node:fs';
import path from 'node:path';

/**
 * Which editor project a document became: `.motionscript/editor.json` beside the document, one entry per document
 * file name. `open` updates the linked project instead of importing a copy, and `pull` writes that project back.
 * Delete the entry (or pass `--new`) to import a fresh copy.
 */
export interface EditorLink {
    editor: string;
    projectId: string;
    name?: string;
    updatedAt: string;
}

interface LinkFile {
    documents: Record<string, EditorLink>;
}

export function linkFilePath(documentPath: string): string {
    return path.join(path.dirname(documentPath), '.motionscript', 'editor.json');
}

function readLinkFile(documentPath: string): LinkFile {
    try {
        const parsed = JSON.parse(fs.readFileSync(linkFilePath(documentPath), 'utf8')) as Partial<LinkFile>;
        return { documents: parsed.documents && typeof parsed.documents === 'object' ? parsed.documents : {} };
    } catch {
        return { documents: {} };
    }
}

export function readLink(documentPath: string): EditorLink | null {
    const link = readLinkFile(documentPath).documents[path.basename(documentPath)];
    return link && typeof link.projectId === 'string' && typeof link.editor === 'string' ? link : null;
}

export function writeLink(documentPath: string, link: Omit<EditorLink, 'updatedAt'>): void {
    const file = readLinkFile(documentPath);
    file.documents[path.basename(documentPath)] = { ...link, updatedAt: new Date().toISOString() };
    const target = linkFilePath(documentPath);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, `${JSON.stringify(file, null, 2)}\n`);
}

export function removeLink(documentPath: string): void {
    const file = readLinkFile(documentPath);
    if (!(path.basename(documentPath) in file.documents)) return;
    delete file.documents[path.basename(documentPath)];
    fs.writeFileSync(linkFilePath(documentPath), `${JSON.stringify(file, null, 2)}\n`);
}
