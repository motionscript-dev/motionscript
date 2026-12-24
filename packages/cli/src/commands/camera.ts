import fs from 'node:fs';
import path from 'node:path';
import { describeCameraMatch3D, matchStageCamera3D, type PictureSize3D } from '@motionscript/runtime';
import { numberFlag, parseSize } from '../args.js';
import type { Context } from '../context.js';
import { CliError, type Outcome } from '../output.js';
import { readJson, readPicture } from '../stage.js';

const SHAPE = '{ "size": [1600, 1200], "points": [{ "name": "door top left", "pixel": [412, 288], "at": [-1.2, 2.1, 0] }, …] }';

export async function camera(ctx: Context): Promise<Outcome> {
    const { flags, positionals, cwd } = ctx.inv;
    if (!positionals[0]) throw new CliError('camera takes a file of point pairs.', `Write one, pixels from the picture's top left and points in the 3D stage's units: ${SHAPE}`, 'INVALID_OPTION');
    const source = path.resolve(cwd, positionals[0]);
    const json = readJson(source);
    const fov = numberFlag(flags.fov, 'fov', (n) => n > 0 && n < 170) ?? (typeof json.fov === 'number' ? json.fov : undefined);
    const result = matchStageCamera3D(json.points, pictureSize(ctx, json.size), { fov, level: Boolean(flags.level) });
    const out = path.resolve(cwd, flags.out ?? path.join(path.dirname(source), `${path.basename(source, path.extname(source))}.camera.json`));
    if (out === source) throw new CliError('--out would replace the points.', 'Name another file.', 'INVALID_OPTION');
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, `${JSON.stringify(result, null, 2)}\n`);
    return { json: { file: out, ...result }, text: [out, ...describeCameraMatch3D(result)].join('\n') };
}

function pictureSize(ctx: Context, given: unknown): PictureSize3D {
    const { flags, cwd } = ctx.inv;
    if (flags.size !== undefined) return parseSize(flags.size);
    if (flags.reference !== undefined) {
        const { width, height } = readPicture(path.resolve(cwd, flags.reference));
        return { width, height };
    }
    const [width, height] = Array.isArray(given) ? given as number[] : [(given as { width?: number })?.width, (given as { height?: number })?.height];
    if (typeof width === 'number' && typeof height === 'number' && width > 0 && height > 0) return { width, height };
    throw new CliError('The size of the picture the pixels were read from is not known.', 'Add "size": [width, height] to the file, or pass --size 1600x1200 or --reference <picture>.', 'NO_SIZE');
}
