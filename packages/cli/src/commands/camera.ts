import fs from 'node:fs';
import path from 'node:path';
import { CameraMatchError, matchCamera, type CameraMatch, type CameraMatchPoint } from '@motionscript/core';
import { decodeImage } from '@motionscript/server';
import { numberFlag, parseSize } from '../args.js';
import type { Context } from '../context.js';
import { CliError, type Outcome } from '../output.js';
import { readJson, round } from '../stage.js';

const SHAPE = '{ "size": [1600, 1200], "points": [{ "name": "door top left", "pixel": [412, 288], "at": [-1.2, 2.1, 0] }, …] }';

export async function camera(ctx: Context): Promise<Outcome> {
    const { flags, positionals, cwd } = ctx.inv;
    if (!positionals[0]) throw new CliError('camera takes a file of point pairs.', `Write one, pixels from the picture's top left and points in the 3D stage's units: ${SHAPE}`, 'INVALID_OPTION');
    const source = path.resolve(cwd, positionals[0]);
    const json = readJson(source);
    const points = pointsOf(json.points);
    const size = pictureSize(ctx, json.size);
    const fov = numberFlag(flags.fov, 'fov', (n) => n > 0 && n < 170) ?? (typeof json.fov === 'number' ? json.fov : undefined);
    let match: CameraMatch;
    try {
        match = matchCamera(points, { ...size, fov, level: Boolean(flags.level) });
    } catch (error) {
        if ((error as Error).name === 'CameraMatchError') throw new CliError((error as Error).message, undefined, (error as CameraMatchError).code);
        throw error;
    }
    const out = path.resolve(cwd, flags.out ?? path.join(path.dirname(source), `${path.basename(source, path.extname(source))}.camera.json`));
    if (out === source) throw new CliError('--out would replace the points.', 'Name another file.', 'INVALID_OPTION');
    const result = { size, ...match };
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, `${JSON.stringify(result, null, 2)}\n`);
    const xyz = (v: { x: number; y: number; z: number }) => `${round(v.x)}, ${round(v.y)}, ${round(v.z)}`;
    const { stage } = match;
    return {
        json: { file: out, ...result },
        text: [
            out,
            `position ${xyz(match.position)}`,
            `target   ${xyz(match.target)}`,
            `roll ${round(match.roll, 2)}°, fov ${round(match.fov, 2)}°`,
            `As a 3D stage's props (which have no roll): orbit ${round(stage.orbit, 2)}, elevation ${round(stage.elevation, 2)}, distance ${round(stage.distance)}, target [${xyz(stage.target)}], fov ${round(stage.fov, 2)}`,
            `Error ${round(match.error.mean, 1)} px on average, ${round(match.error.max, 1)} px at worst:`,
            ...match.points.map((p, i) => `  ${p.name ?? `point ${i + 1}`}: ${p.error === null ? 'behind the camera' : `${round(p.error, 1)} px`}${p.suspect ? '  <- does not fit' : ''}`),
            ...match.warnings.map((w) => `warning: ${w}`),
        ].join('\n'),
    };
}

function pointsOf(value: unknown): CameraMatchPoint[] {
    if (!Array.isArray(value)) throw new CliError('The file has no `points` list.', SHAPE, 'INVALID_POINT');
    return value.map((entry: Record<string, unknown>, i) => {
        const pixel = numbers(entry?.pixel, 2), at = numbers(entry?.at, 3);
        if (!pixel || !at) throw new CliError(`points[${i}] needs \`pixel\` (two numbers) and \`at\` (three numbers).`, SHAPE, 'INVALID_POINT');
        return { ...(typeof entry.name === 'string' && { name: entry.name }), pixel: [pixel[0], pixel[1]], at: [at[0], at[1], at[2]] };
    });
}

/** `[1, 2]` or `{ x: 1, y: 2 }`. */
function numbers(value: unknown, count: number): number[] | null {
    const list = Array.isArray(value) ? value : value && typeof value === 'object' ? ['x', 'y', 'z'].slice(0, count).map((k) => (value as Record<string, unknown>)[k]) : [];
    return list.length === count && list.every((n) => typeof n === 'number' && Number.isFinite(n)) ? list as number[] : null;
}

function pictureSize(ctx: Context, given: unknown): { width: number; height: number } {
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

export function readPicture(file: string): ReturnType<typeof decodeImage> {
    let bytes: Buffer;
    try {
        bytes = fs.readFileSync(file);
    } catch {
        throw new CliError(`${file} does not exist.`, undefined, 'NO_FILE');
    }
    try {
        return decodeImage(bytes);
    } catch (error) {
        throw new CliError(`${path.basename(file)} cannot be read as a picture: ${(error as Error).message}`, 'Give a PNG, JPEG, WebP or GIF.', 'INVALID_FILE');
    }
}
