import fs from 'node:fs';
import path from 'node:path';
import { givenCamera3D, Stage3DError, type GivenCamera3D, type StageHidden3D, type Stage3D, type StageSubjectOptions3D } from '@motionscript/runtime';
import { decodeImage, unpremultiply, type ServerStage3D, type StagePicture3D } from '@motionscript/server';
import { checkDocument, formatCheck, tellLeftOut } from './commands/check.js';
import { parseAt } from './commands/still.js';
import type { Context } from './context.js';
import { CliError } from './output.js';
import type { EngineSession } from './session.js';

/** The 3D stage `--stage` (or `--component`) names at `--at`, open while `work` runs. `unsaid` picks the frame of a document where no `--at` does; the last else. */
export async function withStage<T>(ctx: Context, session: EngineSession, work: (stage: ServerStage3D) => Promise<T>, unsaid?: () => Promise<number | null>): Promise<T> {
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
    const chosen = flags.at === undefined && flags.component === undefined ? await unsaid?.() : null, ats = parseAt(flags.at ?? String(chosen ?? 'last'), fps);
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

/** Which moment of the clip was looked at, for a document whose last one shows something else. */
export async function momentOf({ engine, document }: EngineSession, { frame }: Stage3D): Promise<{ time: number; track: string | null; text: string }> {
    const { fps, totalFrames, tracks } = await engine.timeline({ document }), shown = tracks.filter(({ kind }) => kind !== 'audio');
    const on = shown.filter(({ start, end }) => frame >= start && frame < end).map(({ id }) => id), others = shown.filter(({ id }) => !on.includes(id)).map(({ id }) => id);
    const time = Number((frame / fps).toFixed(3)), quoted = (ids: readonly string[]) => ids.map((id) => `"${id}"`).join(', ');
    return {
        time, track: on[0] ?? null,
        text: `Frame ${frame} of ${totalFrames}, at ${time} s${on.length > 0 ? `, in track ${quoted(on)}` : ''}.${others.length > 0 ? ` Not shown then: ${quoted(others)}; --at names another moment.` : ''}`,
    };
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

/** Closed lines of pixels, or rectangles as `[x, y, width, height]`. */
export function hiddenIn(hidden: unknown): StageHidden3D | undefined {
    if (hidden === undefined) return undefined;
    const numbers = (list: unknown, count: number) => Array.isArray(list) && list.length === count && list.every(Number.isFinite);
    if (!Array.isArray(hidden) || !hidden.every((part) => numbers(part, 4) || (Array.isArray(part) && part.length > 2 && part.every((p) => numbers(p, 2))))) {
        throw new CliError('`hidden` is no list of what stands in front.', 'Give closed lines of pixels or rectangles: { "hidden": [[[412, 700], [640, 690], [655, 900]], [80, 600, 200, 300]] }, x, y, width and height.', 'INVALID_MASK');
    }
    return (hidden as (number[] | [number, number][])[]).map((part) => (typeof part[0] === 'number' ? { x: part[0], y: part[1] as number, width: part[2] as number, height: part[3] as number } : part as [number, number][]));
}

/** `{ "outline": [[[x, y], …]] }` traced in a photo's pixels, or the `rough` one. */
export function outlineIn(entry: { outline?: unknown; rough?: unknown }, what: string, key: 'outline' | 'rough' = 'outline'): { outline: [number, number][][] } {
    const outline = entry[key];
    const closed = Array.isArray(outline) && outline.length > 0 && outline.every((ring) => Array.isArray(ring) && ring.length > 2 && ring.every((p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite)));
    if (!closed) throw new CliError(`${what} holds no ${key === 'rough' ? 'rough ' : ''}outline.`, `Write closed lines of pixels in the photo: { "${key}": [[[412, 288], [640, 290], [655, 900]]] }.`, 'INVALID_MASK');
    return { outline: outline as [number, number][][] };
}
