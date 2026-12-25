import fs from 'node:fs';
import path from 'node:path';
import { describePhotos3D, solveStagePhotos3D, Stage3DError, type PictureSize3D } from '@motionscript/runtime';
import { numberFlag, parseSize } from '../args.js';
import type { Context } from '../context.js';
import { CliError, type Outcome } from '../output.js';
import { readJson, readPicture } from '../stage.js';

const SHAPE = '{ "size": [1600, 1200], "points": [{ "name": "left ear", "pixel": [412, 288], "at": [-0.04, 0.22, 0] }, …], "relations": [{ "mirrored": ["left ear", "right ear"] }] }';

export async function camera(ctx: Context): Promise<Outcome> {
    const { flags, positionals, cwd } = ctx.inv;
    if (!positionals[0]) throw new CliError('camera takes a file of points marked in one or more photos.', `Write one, pixels from the photo's top left and \`at\` a guess in the 3D stage's units: ${SHAPE}`, 'INVALID_OPTION');
    const source = path.resolve(cwd, positionals[0]);
    const json = readJson(source);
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

function sizeOfPicture(file: string): PictureSize3D {
    const { width, height } = readPicture(file);
    return { width, height };
}

async function solved<T>(work: () => Promise<T>): Promise<T> {
    try {
        return await work();
    } catch (error) {
        if (!(error instanceof Stage3DError)) throw error;
        throw new CliError(error.message, error.code === 'NO_SIZE' ? 'Add "size": [width, height] to the photo, or its "file", or pass --size 1600x1200 or --reference <picture>.' : error.fix, error.code);
    }
}
