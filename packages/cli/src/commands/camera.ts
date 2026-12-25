import fs from 'node:fs';
import path from 'node:path';
import { closeUp, closeUps, cutOut, describePhotos3D, photoMarks3D, solveStagePhotos3D, Stage3DError, type CloseUp, type CloseUpOptions, type CutOut, type PictureSize3D, type Region3D } from '@motionscript/runtime';
import { encodePng } from '@motionscript/server';
import { numberFlag, parseSize, regionsFlag } from '../args.js';
import type { Context } from '../context.js';
import { CliError, type Outcome } from '../output.js';
import { hiddenIn, outlineIn, readJson, readPicture } from '../stage.js';

const SHAPE = '{ "size": [1600, 1200], "points": [{ "name": "left ear", "pixel": [412, 288], "at": [-0.04, 0.22, 0] }, …], "relations": [{ "mirrored": ["left ear", "right ear"] }] }';

export async function camera(ctx: Context): Promise<Outcome> {
    const { flags, positionals, cwd } = ctx.inv;
    if (!positionals[0]) throw new CliError('camera takes a file of points marked in one or more photos, or a photo to look at closely.', `Write one, pixels from the photo's top left and \`at\` a guess in the 3D stage's units: ${SHAPE}`, 'INVALID_OPTION');
    const source = path.resolve(cwd, positionals[0]);
    if (/\.(png|jpe?g|webp|gif)$/i.test(source)) return look(ctx, source, {});
    const json = readJson(source);
    if (flags.region !== undefined || flags.photo !== undefined) return lookAtMarks(ctx, source, json);
    const fov = numberFlag(flags.fov, 'fov', (n) => n >= 1 && n <= 150);
    const said = flags.size !== undefined ? parseSize(flags.size) : flags.reference !== undefined ? sizeOfPicture(path.resolve(cwd, flags.reference)) : null;
    const result = await solved(() => solveStagePhotos3D(said && json.photos === undefined ? { ...json, size: [said.width, said.height] } : json, {
        fov, level: Boolean(flags.level),
        sizeOf: ({ file }) => (typeof file === 'string' ? sizeOfPicture(path.resolve(path.dirname(source), file)) : null),
    }));
    const out = path.resolve(cwd, flags.out ?? path.join(path.dirname(source), `${path.basename(source, path.extname(source))}.camera.json`));
    if (out === source) throw new CliError('--out would replace the points.', 'Name another file.', 'INVALID_OPTION');
    // Files are named from where the answer is written, which `compare` reads them from.
    const photos = result.photos.map((photo) => ({
        ...photo,
        ...Object.fromEntries(['file', 'mask'].flatMap((key) => (typeof photo[key] === 'string' ? [[key, path.relative(path.dirname(out), path.resolve(path.dirname(source), photo[key]))]] : []))),
    }));
    const cuts = result.photos.map((photo, i) => {
        const cut = photo.rough === undefined ? null : cutFrom(photo, typeof photo.file === 'string' ? path.resolve(path.dirname(source), photo.file) : flags.reference === undefined ? null : path.resolve(cwd, flags.reference));
        if (cut) Object.assign(photos[i], { outline: cut.outline, rough: undefined });
        return cut;
    });
    const answer = { ...result, photos };
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, `${JSON.stringify(answer, null, 2)}\n`);
    return { json: { file: out, ...answer }, text: [out, ...describePhotos3D(result), ...cuts.flatMap((cut, i) => (cut ? [describeCut(photos[i].name, cut)] : []))].join('\n') };
}

/** A photo of the points file with what was marked in it, to see whether each mark is on its spot. */
function lookAtMarks(ctx: Context, source: string, json: Record<string, unknown>): Outcome {
    const { flags, cwd } = ctx.inv, name = flags.photo;
    const photos = (Array.isArray(json.photos) ? json.photos : [json]) as { name?: string; file?: string; rough?: unknown; outline?: unknown; hidden?: unknown }[];
    const photo = name === undefined && photos.length === 1 ? photos[0] : photos.find((entry) => entry.name === name);
    if (!photo) throw new CliError(name === undefined ? 'The file is of several photos.' : `There is no photo "${name}" in ${path.basename(source)}.`, `Name one with --photo: ${photos.map((entry) => entry.name).join(', ')}.`, 'INVALID_OPTION');
    const file = flags.reference !== undefined ? path.resolve(cwd, flags.reference) : typeof photo.file === 'string' ? path.resolve(path.dirname(source), photo.file) : null;
    if (file === null) throw new CliError('The photo does not say where its picture is.', 'Give it a "file", or pass --reference <picture>.', 'INVALID_OPTION');
    const cut = photo.rough === undefined ? null : cutFrom(photo, file);
    return look(ctx, file, {
        marks: photoMarks3D(json, photo.name),
        ...(cut ? { outline: cut.outline, rough: outlineIn(photo, '', 'rough').outline } : photo.outline !== undefined && outlineIn(photo, `The photo "${photo.name ?? path.basename(file)}"`)),
    }, cut ? describeCut(photo.name, cut, true) : undefined);
}

/** Parts of a picture, enlarged under a grid of its pixels. */
function look({ inv: { flags, cwd } }: Context, source: string, over: Omit<CloseUpOptions, 'region' | 'size'>, said?: string): Outcome {
    const regions = flags.region === undefined || flags.region === 'all' ? [] : regionsFlag(flags.region), image = readPicture(source);
    const several = regions.length > 1 ? stage3d(() => closeUps(image, regions, over)) : null;
    const { picture, ...one } = several ? { picture: several.sheet } : stage3d(() => closeUp(image, { ...over, region: regions[0] }));
    const parts = several?.parts ?? [one as Omit<CloseUp, 'picture'>];
    const out = path.resolve(cwd, flags.out ?? path.join('out', 'look', `${path.basename(source, path.extname(source))}.png`));
    if (out === source) throw new CliError('--out would replace the picture.', 'Name another file.', 'INVALID_OPTION');
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, encodePng(picture.data, picture.width, picture.height));
    return {
        json: { file: out, width: picture.width, height: picture.height, ...(several ? { parts } : one) },
        text: [
            out, ...parts.map(({ region: { x, y, width, height }, step, zoom, ...part }) => `${'name' in part ? `"${part.name as string}": pixels` : 'Pixels'} ${x} to ${x + width} across and ${y} to ${y + height} down, ${Number(zoom.toFixed(2))} times as large, a line every ${step}.`),
            'Write down the numbers on the lines.', ...(said === undefined ? [] : [said]),
        ].join('\n'),
    };
}

/** A photo's `rough` outline moved to the edges in its picture. */
function cutFrom(photo: { name?: string; rough?: unknown; outline?: unknown; mask?: unknown; hidden?: unknown }, file: string | null): CutOut {
    const what = photo.name === undefined ? 'The photo' : `The photo "${photo.name}"`;
    if (photo.outline !== undefined || photo.mask !== undefined) throw new CliError(`${what} has a rough outline and another.`, 'Keep one of `rough`, `outline` and `mask`.', 'INVALID_MASK');
    if (file === null) throw new CliError(`${what} does not say where its picture is, which its rough outline is refined on.`, 'Give it a "file", or pass --reference <picture>.', 'INVALID_OPTION');
    const { outline } = outlineIn(photo, what, 'rough');
    return stage3d(() => cutOut(readPicture(file), outline, { hidden: hiddenIn(photo.hidden) }));
}

function describeCut(name: string | undefined, { outline, moved, stopped, unsure }: CutOut, looking = false): string {
    const px = (value: number) => Number(value.toFixed(value < 10 ? 1 : 0));
    const at = (parts: readonly Region3D[]) => `--region "${parts.slice(0, 6).map(({ x, y, width, height }) => {
        const room = Math.round(Math.max(width, height, 60) / 4);
        return `${Math.max(0, x - room)},${Math.max(0, y - room)},${width + 2 * room},${height + 2 * room}`;
    }).join(' ')}"`;
    return [
        `The rough outline${name === undefined ? '' : ` of "${name}"`} went to the edges near it, ${px(moved.mean)} px on average and ${px(moved.most)} at most${outline.length > 1 ? `, in ${outline.length} closed lines` : ''}.${looking ? '' : ` Look at it with --photo ${name}.`}`,
        ...(stopped.length > 0 ? [`It went as far as it may in ${stopped.length} ${stopped.length > 1 ? 'places' : 'place'}; put a point of the rough line on the edge there: ${at(stopped)}.`] : []),
        ...(unsure.length > 0 ? [`Little tells the subject from what is behind it here, or the edge is further off: ${at(unsure)}.`] : []),
    ].join('\n');
}

function sizeOfPicture(file: string): PictureSize3D {
    const { width, height } = readPicture(file);
    return { width, height };
}

async function solved<T>(work: () => Promise<T>): Promise<T> {
    return work().catch(told);
}

function stage3d<T>(work: () => T): T {
    try {
        return work();
    } catch (error) {
        return told(error);
    }
}

function told(error: unknown): never {
    if (!(error instanceof Stage3DError)) throw error;
    throw new CliError(error.message, error.code === 'NO_SIZE' ? 'Add "size": [width, height] to the photo, or its "file", or pass --size 1600x1200 or --reference <picture>.' : error.fix, error.code);
}
