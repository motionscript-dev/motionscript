import fs from 'node:fs';
import path from 'node:path';
import type { Context } from '../context.js';
import { fetchStatus, postExport, readEditorFiles, readyEditor } from '../editors.js';
import { readLink, writeLink } from '../links.js';
import { scanAssets } from '../manifest.js';
import { CliError, type Outcome } from '../output.js';
import { editorsDir } from '../paths.js';
import { readDocument } from '../project.js';
import { namingShaderFiles, withShaderFiles, type ShaderFile } from '../shader-files.js';

/**
 * Writes the project open in the editor back to the document: the edits made there, with the media it uses under
 * `public/`. Refuses unless the open project is the one the document is linked to (or `--project` names). The file
 * it replaces is kept as `.motionscript/<name>.before-pull.json`.
 */
export async function pull(ctx: Context): Promise<Outcome> {
    const { flags, positionals, cwd } = ctx.inv;
    const documentPath = path.resolve(cwd, positionals[0] ?? 'video.json');
    if (path.extname(documentPath).toLowerCase() !== '.json') throw new CliError(`${documentPath} is not a .json file.`, undefined, 'INVALID_OPTION');

    const files = readEditorFiles(editorsDir(ctx.env)).map((f) => f.editor).filter((e) => !flags.editor || e.id === flags.editor);
    const editor = await readyEditor(files);
    if (!editor) {
        throw new CliError('No editor is running with a project open.', 'Open the project in the editor, then run `motionscript pull` again.', 'NOT_RUNNING');
    }
    const workspace = (await fetchStatus(editor).catch(() => null))?.workspace?.id ?? null;
    const projectId = flags.project ?? readLink(documentPath, editor.id, workspace)?.projectId ?? null;

    let backup: string | null = null;
    let shaders: ShaderFile[] = [];
    if (fs.existsSync(documentPath)) {
        shaders = shaderFilesOf(documentPath);
        backup = path.join(path.dirname(documentPath), '.motionscript', `${path.basename(documentPath, '.json')}.before-pull.json`);
        fs.mkdirSync(path.dirname(backup), { recursive: true });
        fs.copyFileSync(documentPath, backup);
    }
    const exported = await postExport(editor, documentPath, { projectId });
    if (shaders.length > 0) fs.writeFileSync(documentPath, `${JSON.stringify(namingShaderFiles(readDocument(documentPath), shaders), null, 2)}\n`);
    if (exported.projectId) writeLink(documentPath, { editor: editor.id, ...(workspace && { workspace }), projectId: exported.projectId, ...(exported.name && { name: exported.name }) });

    // The editor reports families it held no file for, such as its own catalog's; a render only needs them here.
    const declared = new Set(
        Object.values(scanAssets(path.join(path.dirname(documentPath), 'public'), { ffprobe: null }).manifest.font).map((f) => f.fontFamily.toLowerCase()),
    );
    const missingFonts = exported.missingFonts.filter((family) => !declared.has(family.toLowerCase()));
    const lines = [
        `Wrote ${documentPath} from "${exported.name ?? 'the open project'}" in ${editor.name}${exported.files.length ? `, with ${exported.files.length} file${exported.files.length === 1 ? '' : 's'} in public/` : ''}.`,
        ...exported.components.map((c) => `Wrote components/${c.slug}/ (the "${c.key}" node type).`),
        ...(backup ? [`The previous version is ${backup}.`] : []),
        ...missingFonts.map((family) => `note: "${family}" is not in public/fonts; run \`motionscript fonts add "${family}"\` before rendering.`),
    ];
    return {
        json: { editor: { id: editor.id, name: editor.name }, document: documentPath, backup, ...exported, missingFonts },
        text: lines.join('\n'),
    };
}

/** The shader files the document names now, so that what the editor has not changed goes on naming them. One that cannot be read is replaced all the same. */
function shaderFilesOf(documentPath: string): ShaderFile[] {
    try {
        return withShaderFiles(readDocument(documentPath), path.dirname(documentPath)).files;
    } catch {
        return [];
    }
}
