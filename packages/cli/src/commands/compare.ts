import fs from 'node:fs';
import path from 'node:path';
import { checkCompareOptions3D, compareStage3D, type Stage3D, type StageHidden3D, type StageMask3D, type StagePhoto3D } from '@motionscript/runtime';
import { encodePng } from '@motionscript/server';
import { numberFlag, regionFlag } from '../args.js';
import type { Context } from '../context.js';
import { CliError, type Outcome } from '../output.js';
import { withEngine, type EngineSession } from '../session.js';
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
    if (flags.out !== undefined && /\.(png|jpe?g|webp)$/i.test(flags.out)) throw new CliError(`compare writes one sheet for each photo, and ${flags.out} is one file.`, 'Name a folder with --out: each sheet in it is called like its photo.', 'INVALID_OPTION');
    return withEngine(ctx, (session) => withStage(ctx, session, async (stage) => {
        const { sheets, report, text } = await compareStage3D(stage, options);
        const out = path.resolve(cwd, flags.out ?? path.join(session.project.root, 'out', 'compare')), moment = flags.component === undefined ? await momentOf(session, stage) : null;
        fs.mkdirSync(out, { recursive: true });
        const files = sheets.map((sheet, i) => {
            const name = options.photos[i].name ?? path.basename(flags.reference!, path.extname(flags.reference!));
            const file = path.join(out, `${name.replace(/[^\p{L}\p{N}._-]+/gu, '_')}.png`);
            fs.writeFileSync(file, encodePng(sheet.data, sheet.width, sheet.height));
            return { file, width: sheet.width, height: sheet.height };
        });
        for (const m of session.messages) ctx.io.err(`${m.type}: ${m.text}`);
        return {
            json: { files: files.map(({ file }) => file), ...report, ...(moment && { time: moment.time, track: moment.track }), photos: report.photos.map((photo, i) => ({ ...files[i], ...photo })), messages: session.messages },
            text: [...files.map(({ file }) => file), ...(moment ? [moment.text] : []), ...text].join('\n'),
        };
    }), { withoutDocument: flags.component !== undefined });
}

/** Which moment of the clip was compared, for a document whose last one shows something else. */
async function momentOf({ engine, document }: EngineSession, { frame }: Stage3D): Promise<{ time: number; track: string | null; text: string }> {
    const { fps, totalFrames, tracks } = await engine.timeline({ document }), shown = tracks.filter(({ kind }) => kind !== 'audio');
    const on = shown.filter(({ start, end }) => frame >= start && frame < end).map(({ id }) => id), others = shown.filter(({ id }) => !on.includes(id)).map(({ id }) => id);
    const time = Number((frame / fps).toFixed(3)), quoted = (ids: readonly string[]) => ids.map((id) => `"${id}"`).join(', ');
    return {
        time, track: on[0] ?? null,
        text: `Frame ${frame} of ${totalFrames}, at ${time} s${on.length > 0 ? `, in track ${quoted(on)}` : ''}.${others.length > 0 ? ` Not shown then: ${quoted(others)}; --at names another moment.` : ''}`,
    };
}

/** The one photo of `--reference`, or every photo of the file `camera` wrote that says where its picture is. */
function readPhotos({ inv: { flags, cwd } }: Context): StagePhoto3D[] {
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
    if (chosen.length === 0) throw new CliError('compare needs the picture to compare with.', `${USAGE}, or a --camera file whose photos name their \`file\``, 'INVALID_OPTION');
    if (flags.mask !== undefined && chosen.length > 1) throw new CliError('One --mask cannot be that of several photos.', 'Give each photo its `mask` or `outline` in the points file, or name one with --photo.', 'INVALID_OPTION');
    return chosen.map((entry) => ({ name: entry.name, reference: readPicture(from(entry.file!)), mask: maskOf(entry), hidden: hiddenOf(entry), camera: readCamera(file!, entry.name) }));
}

/** A picture, or `{ "outline": [[[x, y], …]] }` traced in the reference's pixels. */
function readMask(file: string): StageMask3D {
    return path.extname(file).toLowerCase() === '.json' ? outlineIn(readJson(file), path.basename(file)) : readPicture(file);
}

/** Closed lines of pixels, or rectangles as `[x, y, width, height]`. */
function hiddenIn(hidden: unknown): StageHidden3D | undefined {
    if (hidden === undefined) return undefined;
    const numbers = (list: unknown, count: number) => Array.isArray(list) && list.length === count && list.every(Number.isFinite);
    if (!Array.isArray(hidden) || !hidden.every((part) => numbers(part, 4) || (Array.isArray(part) && part.length > 2 && part.every((p) => numbers(p, 2))))) {
        throw new CliError('`hidden` is no list of what stands in front.', 'Give closed lines of pixels or rectangles: { "hidden": [[[412, 700], [640, 690], [655, 900]], [80, 600, 200, 300]] }, x, y, width and height.', 'INVALID_MASK');
    }
    return (hidden as (number[] | [number, number][])[]).map((part) => (typeof part[0] === 'number' ? { x: part[0], y: part[1] as number, width: part[2] as number, height: part[3] as number } : part as [number, number][]));
}

function outlineIn({ outline }: { outline?: unknown }, what: string): StageMask3D {
    const closed = Array.isArray(outline) && outline.length > 0 && outline.every((ring) => Array.isArray(ring) && ring.length > 2 && ring.every((p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite)));
    if (!closed) throw new CliError(`${what} holds no outline.`, 'Write closed lines of pixels in the reference: { "outline": [[[412, 288], [640, 290], [655, 900]]] }.', 'INVALID_MASK');
    return { outline: outline as [number, number][][] };
}
