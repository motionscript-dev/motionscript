import path from 'node:path';
import type { StageHidden3D, StageMask3D, StagePhoto3D } from '@motionscript/runtime';
import type { Context } from './context.js';
import { CliError } from './output.js';
import { hiddenIn, outlineIn, readCamera, readJson, readPicture } from './stage.js';

/** The one photo of `--reference`, or every photo of the file `camera` wrote that says where its picture is. */
export function readPhotos({ inv: { flags, cwd } }: Context, command: string, usage: string): StagePhoto3D[] {
    const file = flags.camera === undefined ? undefined : path.resolve(cwd, flags.camera);
    const json = file === undefined ? undefined : readJson(file);
    const entries = (Array.isArray(json?.photos) ? json.photos : []) as { name: string; file?: string; mask?: string; outline?: unknown; hidden?: unknown }[];
    const from = (name: string) => path.resolve(path.dirname(file!), name);
    const wanted = flags.photo?.split(',').map((name) => name.trim()).filter(Boolean);
    for (const name of wanted ?? []) {
        if (!entries.some((entry) => entry.name === name)) throw new CliError(`There is no photo "${name}" in ${file ? path.basename(file) : 'a --camera file'}.`, entries.length > 0 ? `It has ${entries.map((entry) => `"${entry.name}"`).join(', ')}.` : 'Pass what `camera` wrote as --camera.', 'INVALID_OPTION');
    }
    const maskOf = (entry: (typeof entries)[number] | undefined): StageMask3D | undefined => {
        if (flags.mask !== undefined) return readMask(path.resolve(cwd, flags.mask));
        if (entry?.outline !== undefined && entry.mask !== undefined) throw new CliError(`The photo "${entry.name}" has both a mask and an outline.`, 'Keep one of the two.', 'INVALID_MASK');
        return entry?.outline !== undefined ? outlineIn(entry, `The photo "${entry.name}"`) : entry?.mask !== undefined ? readMask(from(entry.mask)) : undefined;
    };
    /** From where the mask is, else from the photo's entry. */
    const hiddenOf = (entry: (typeof entries)[number] | undefined): StageHidden3D | undefined => {
        const own = flags.mask !== undefined && path.extname(flags.mask).toLowerCase() === '.json' ? readJson(path.resolve(cwd, flags.mask)).hidden : undefined;
        return hiddenIn(own ?? entry?.hidden);
    };
    if (flags.reference !== undefined) {
        const reference = path.resolve(cwd, flags.reference);
        const entry = entries.length === 1 ? entries[0] : entries.find((e) => (wanted ? e.name === wanted[0] : e.file !== undefined && from(e.file) === reference));
        return [{ ...(entry && entries.length > 1 && { name: entry.name }), reference: readPicture(reference), mask: maskOf(entry), hidden: hiddenOf(entry), camera: file === undefined ? undefined : readCamera(file, entry?.name) }];
    }
    const chosen = entries.filter((entry) => entry.file !== undefined && (!wanted || wanted.includes(entry.name)));
    if (chosen.length === 0) throw new CliError(`${command} needs photos.`, `${usage}, or a --camera file whose photos name their \`file\``, 'INVALID_OPTION');
    if (flags.mask !== undefined && chosen.length > 1) throw new CliError('One --mask cannot be that of several photos.', 'Give each photo its `mask` or `outline` in the points file, or name one with --photo.', 'INVALID_OPTION');
    return chosen.map((entry) => ({ name: entry.name, reference: readPicture(from(entry.file!)), mask: maskOf(entry), hidden: hiddenOf(entry), camera: readCamera(file!, entry.name) }));
}

/** A picture, or `{ "outline": [[[x, y], …]] }` traced in the reference's pixels. */
function readMask(file: string): StageMask3D {
    return path.extname(file).toLowerCase() === '.json' ? outlineIn(readJson(file), path.basename(file)) : readPicture(file);
}
