import fs from 'node:fs';
import path from 'node:path';
import { givenCamera3D, Stage3DError, type GivenCamera3D, type StageSubjectOptions3D } from '@motionscript/runtime';
import { decodeImage, unpremultiply, type ServerStage3D, type StagePicture3D } from '@motionscript/server';
import { checkDocument, formatCheck, tellLeftOut } from './commands/check.js';
import { parseAt } from './commands/still.js';
import type { Context } from './context.js';
import { CliError } from './output.js';
import type { EngineSession } from './session.js';

/** The 3D stage `--stage` (or `--component`) names at `--at`, open while `work` runs. */
export async function withStage<T>(ctx: Context, session: EngineSession, work: (stage: ServerStage3D) => Promise<T>): Promise<T> {
    const { flags } = ctx.inv;
    const { engine, document, project } = session;
    if (typeof engine.withStage3D !== 'function') {
        throw new CliError(`The engine in ${project.root} cannot open a 3D stage.`, 'Update its @motionscript packages to this command\'s version.', 'NOT_SUPPORTED');
    }
    if (!flags.force && flags.component === undefined) {
        const result = await checkDocument(session);
        if (!result.ok) throw new CliError(formatCheck('The document', result), 'Fix the errors (`motionscript check`), or pass --force to go on anyway.', 'INVALID_DOCUMENT');
    }
    await tellLeftOut(session);
    const fps = flags.component !== undefined ? 30 : (await engine.timeline({ document })).fps;
    const ats = parseAt(flags.at ?? 'last', fps);
    if (ats.length !== 1) throw new CliError('--at takes one frame here: first, mid, last, a frame or a time like 2.5s.', undefined, 'INVALID_OPTION');
    let { frame } = ats[0];
    if (frame === 'mid') frame = flags.component !== undefined ? 15 : Math.floor((await engine.timeline({ document })).totalFrames / 2);
    return engine.withStage3D({ document, component: flags.component, stage: flags.stage, frame }, (stage) => {
        // The engine holds a frame past the end at the last one, which is not what was asked for.
        if (typeof frame === 'number' && frame >= stage.totalFrames) {
            throw new CliError(`--at ${ats[0].label} is past the end: there are ${stage.totalFrames} frames, ${Number((stage.totalFrames / fps).toFixed(3))} seconds.`, 'Name an earlier one, or last.', 'INVALID_OPTION');
        }
        return work(stage);
    });
}

/** `--node`, `--hide` and `--backdrop`. */
export function subjectFlags({ inv: { flags } }: Context): StageSubjectOptions3D {
    const ids = (value: string | undefined) => value?.split(',').map((id) => id.trim()).filter(Boolean);
    return { nodes: ids(flags.node), hide: ids(flags.hide), backdrop: Boolean(flags.backdrop) };
}

/** The camera in a file; of a file with those of several photos, the one of `photo`. */
export function readCamera(file: string, photo?: string): GivenCamera3D {
    try {
        return givenCamera3D(readJson(file), photo);
    } catch (error) {
        throw error instanceof Stage3DError ? new CliError(`${path.basename(file)} holds no camera to use: ${error.message}`, error.fix, error.code) : error;
    }
}

export function readJson(file: string): Record<string, unknown> {
    let text: string;
    try {
        text = fs.readFileSync(file, 'utf8');
    } catch {
        throw new CliError(`${file} does not exist.`, undefined, 'NO_FILE');
    }
    try {
        const json = JSON.parse(text) as unknown;
        if (typeof json === 'object' && json !== null && !Array.isArray(json)) return json as Record<string, unknown>;
    } catch (error) {
        throw new CliError(`${path.basename(file)} is not JSON: ${(error as Error).message}`, undefined, 'INVALID_FILE');
    }
    throw new CliError(`${path.basename(file)} is not a JSON object.`, undefined, 'INVALID_FILE');
}

export function readPicture(file: string): StagePicture3D {
    let bytes: Buffer;
    try {
        bytes = fs.readFileSync(file);
    } catch {
        throw new CliError(`${file} does not exist.`, undefined, 'NO_FILE');
    }
    try {
        const { width, height, data } = decodeImage(bytes);
        return { width, height, data: unpremultiply(data) };
    } catch (error) {
        throw new CliError(`${path.basename(file)} cannot be read as a picture: ${(error as Error).message}`, 'Give a PNG, JPEG, WebP or GIF.', 'INVALID_FILE');
    }
}
