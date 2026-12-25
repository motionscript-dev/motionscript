import fs from 'node:fs';
import path from 'node:path';
import { checkCompareOptions3D, compareStage3D, type Region3D, type StageMask3D, type StagePhoto3D } from '@motionscript/runtime';
import { encodePng } from '@motionscript/server';
import { numberFlag } from '../args.js';
import type { Context } from '../context.js';
import { CliError, type Outcome } from '../output.js';
import { withEngine } from '../session.js';
import { readCamera, readJson, readPicture, subjectFlags, withStage } from '../stage.js';

const USAGE = 'motionscript compare video.json --reference photo.jpg [--mask mask.png] [--camera points.camera.json]';

export async function compare(ctx: Context): Promise<Outcome> {
    const { flags, cwd } = ctx.inv;
    const cols = numberFlag(flags.cols, 'cols');
    const options = {
        ...subjectFlags(ctx),
        photos: readPhotos(ctx),
        region: regionFlag(flags.region),
        fit: !flags['no-fit'],
        scale: numberFlag(flags.scale, 'scale'),
        columns: cols === undefined ? undefined : Math.round(cols),
    };
    checkCompareOptions3D(options);
    return withEngine(ctx, (session) => withStage(ctx, session, async (stage) => {
        const { sheets, report, text } = await compareStage3D(stage, options);
        const out = path.resolve(cwd, flags.out ?? path.join(session.project.root, 'out', 'compare', 'compare.png'));
        fs.mkdirSync(path.dirname(out), { recursive: true });
        const files = sheets.map((sheet, i) => {
            const file = sheets.length === 1 ? out : path.join(path.dirname(out), `${path.basename(out, path.extname(out))}-${report.photos[i].name.replace(/[^\p{L}\p{N}._-]+/gu, '_')}.png`);
            fs.writeFileSync(file, encodePng(sheet.data, sheet.width, sheet.height));
            return { file, width: sheet.width, height: sheet.height };
        });
        for (const m of session.messages) ctx.io.err(`${m.type}: ${m.text}`);
        return {
            json: { files: files.map(({ file }) => file), ...report, photos: report.photos.map((photo, i) => ({ ...files[i], ...photo })), messages: session.messages },
            text: [...files.map(({ file }) => file), ...text].join('\n'),
        };
    }), { withoutDocument: flags.component !== undefined });
}

/** The one photo of `--reference`, or every photo of the file `camera` wrote that says where its picture is. */
function readPhotos({ inv: { flags, cwd } }: Context): StagePhoto3D[] {
    const file = flags.camera === undefined ? undefined : path.resolve(cwd, flags.camera);
    const json = file === undefined ? undefined : readJson(file);
    const entries = (Array.isArray(json?.photos) ? json.photos : []) as { name: string; file?: string; mask?: string; outline?: unknown }[];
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
    if (flags.reference !== undefined) {
        const reference = path.resolve(cwd, flags.reference);
        const entry = entries.length === 1 ? entries[0] : entries.find((e) => (wanted ? e.name === wanted[0] : e.file !== undefined && from(e.file) === reference));
        return [{ ...(entry && entries.length > 1 && { name: entry.name }), reference: readPicture(reference), mask: maskOf(entry), camera: file === undefined ? undefined : readCamera(file, entry?.name) }];
    }
    const chosen = entries.filter((entry) => entry.file !== undefined && (!wanted || wanted.includes(entry.name)));
    if (chosen.length === 0) throw new CliError('compare needs the picture to compare with.', `${USAGE}, or a --camera file whose photos name their \`file\``, 'INVALID_OPTION');
    if (flags.mask !== undefined && chosen.length > 1) throw new CliError('One --mask cannot be that of several photos.', 'Give each photo its `mask` or `outline` in the points file, or name one with --photo.', 'INVALID_OPTION');
    return chosen.map((entry) => ({ name: entry.name, reference: readPicture(from(entry.file!)), mask: maskOf(entry), camera: readCamera(file!, entry.name) }));
}

function regionFlag(value: string | undefined): 'subject' | 'all' | Region3D | undefined {
    if (value === undefined || value === 'subject' || value === 'all') return value;
    const [x, y, width, height, ...rest] = value.split(',').map(Number);
    if (rest.length > 0 || ![x, y, width, height].every(Number.isFinite)) throw new CliError(`--region: ${JSON.stringify(value)} is no part of a photo.`, 'Use subject, all or x,y,width,height in the photo\'s pixels.', 'INVALID_OPTION');
    return { x, y, width, height };
}

/** A picture, or `{ "outline": [[[x, y], …]] }` traced in the reference's pixels. */
function readMask(file: string): StageMask3D {
    return path.extname(file).toLowerCase() === '.json' ? outlineIn(readJson(file), path.basename(file)) : readPicture(file);
}

function outlineIn({ outline }: { outline?: unknown }, what: string): StageMask3D {
    const closed = Array.isArray(outline) && outline.length > 0 && outline.every((ring) => Array.isArray(ring) && ring.length > 2 && ring.every((p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite)));
    if (!closed) throw new CliError(`${what} holds no outline.`, 'Write closed lines of pixels in the reference: { "outline": [[[412, 288], [640, 290], [655, 900]]] }.', 'INVALID_MASK');
    return { outline: outline as [number, number][][] };
}
