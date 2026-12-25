import fs from 'node:fs';
import path from 'node:path';
import { closeUp, describePhotos3D, photoMarks3D, solveStagePhotos3D, Stage3DError, type CloseUpOptions, type PictureSize3D } from '@motionscript/runtime';
import { encodePng } from '@motionscript/server';
import { numberFlag, parseSize, regionFlag } from '../args.js';
import type { Context } from '../context.js';
import { CliError, type Outcome } from '../output.js';
import { readJson, readPicture } from '../stage.js';

const SHAPE = '{ "size": [1600, 1200], "points": [{ "name": "left ear", "pixel": [412, 288], "at": [-0.04, 0.22, 0] }, …], "relations": [{ "mirrored": ["left ear", "right ear"] }] }';

export async function camera(ctx: Context): Promise<Outcome> {
    const { flags, positionals, cwd } = ctx.inv;
    if (!positionals[0]) throw new CliError('camera takes a file of points marked in one or more photos, or a photo to look at closely.', `Write one, pixels from the photo's top left and \`at\` a guess in the 3D stage's units: ${SHAPE}`, 'INVALID_OPTION');
    const source = path.resolve(cwd, positionals[0]);
    if (/\.(png|jpe?g|webp|gif)$/i.test(source)) return look(ctx, source, []);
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
    const answer = { ...result, photos };
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, `${JSON.stringify(answer, null, 2)}\n`);
    return { json: { file: out, ...answer }, text: [out, ...describePhotos3D(result)].join('\n') };
}

/** A photo of the points file with what was marked in it, to see whether each mark is on its spot. */
function lookAtMarks(ctx: Context, source: string, json: Record<string, unknown>): Outcome {
    const { flags, cwd } = ctx.inv, name = flags.photo;
    const photos = (Array.isArray(json.photos) ? json.photos : [json]) as { name?: string; file?: string }[];
    const photo = name === undefined && photos.length === 1 ? photos[0] : photos.find((entry) => entry.name === name);
    if (!photo) throw new CliError(name === undefined ? 'The file is of several photos.' : `There is no photo "${name}" in ${path.basename(source)}.`, `Name one with --photo: ${photos.map((entry) => entry.name).join(', ')}.`, 'INVALID_OPTION');
    const file = flags.reference !== undefined ? path.resolve(cwd, flags.reference) : typeof photo.file === 'string' ? path.resolve(path.dirname(source), photo.file) : null;
    if (file === null) throw new CliError('The photo does not say where its picture is.', 'Give it a "file", or pass --reference <picture>.', 'INVALID_OPTION');
    return look(ctx, file, photoMarks3D(json, photo.name));
}

/** A part of a picture, enlarged under a grid of its pixels. */
function look({ inv: { flags, cwd } }: Context, source: string, marks: CloseUpOptions['marks']): Outcome {
    const region = regionFlag(flags.region);
    const { picture, step, zoom, region: shown } = stage3d(() => closeUp(readPicture(source), { region: typeof region === 'object' ? region : undefined, marks }));
    const out = path.resolve(cwd, flags.out ?? path.join('out', 'look', `${path.basename(source, path.extname(source))}.png`));
    if (out === source) throw new CliError('--out would replace the picture.', 'Name another file.', 'INVALID_OPTION');
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, encodePng(picture.data, picture.width, picture.height));
    return {
        json: { file: out, width: picture.width, height: picture.height, region: shown, step, zoom },
        text: `${out}\nPixels ${shown.x} to ${shown.x + shown.width} across and ${shown.y} to ${shown.y + shown.height} down, ${Number(zoom.toFixed(2))} times as large, a line every ${step}. Write down the numbers on the lines.`,
    };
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
