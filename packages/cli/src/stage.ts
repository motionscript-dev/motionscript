import fs from 'node:fs';
import path from 'node:path';
import { backdropParts3D, partsBounds3D, stageCamera3D, type Box3, type CameraData3D, type ScenePart3D } from '@motionscript/core';
import type { ServerStage3D } from '@motionscript/server';
import { checkDocument, formatCheck } from './commands/check.js';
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
    const fps = flags.component !== undefined ? 30 : (await engine.timeline({ document })).fps;
    const ats = parseAt(flags.at ?? 'last', fps);
    if (ats.length !== 1) throw new CliError('--at takes one frame here: first, mid, last, a frame or a time like 2.5s.', undefined, 'INVALID_OPTION');
    let { frame } = ats[0];
    if (frame === 'mid') frame = flags.component !== undefined ? 15 : Math.floor((await engine.timeline({ document })).totalFrames / 2);
    return engine.withStage3D({ document, component: flags.component, stage: flags.stage, frame }, work);
}

export interface Subject {
    parts: ScenePart3D[];
    /** Every part that is not the subject, by `op`. */
    omit: number[];
    backdrops: ScenePart3D[];
    /** Around the subject. */
    bounds: Box3;
}

/** What `--node`, `--hide` and `--backdrop` leave of a stage. */
export function subjectOf(ctx: Context, stage: ServerStage3D): Subject {
    const { flags } = ctx.inv;
    const known = new Set(stage.parts.flatMap((part) => part.nodes));
    const ids = (value: string | undefined, name: string) => {
        const list = value?.split(',').map((id) => id.trim()).filter(Boolean) ?? [];
        for (const id of list) {
            if (!known.has(id)) throw new CliError(`--${name}: nothing in the 3D stage "${stage.id}" is drawn by a node "${id}".`, `Its nodes: ${[...known].join(', ') || 'none'}.`, 'UNKNOWN_NODE');
        }
        return list;
    };
    const only = ids(flags.node, 'node'), hidden = ids(flags.hide, 'hide');
    const shown = stage.parts.filter((part) => (only.length === 0 || only.some((id) => part.nodes.includes(id))) && !hidden.some((id) => part.nodes.includes(id)));
    const backdrops = flags.backdrop ? [] : backdropParts3D(shown);
    const parts = shown.filter((part) => !backdrops.includes(part));
    const bounds = partsBounds3D(parts);
    if (!bounds) throw new CliError(`Nothing left in the 3D stage "${stage.id}" can be measured.`, 'Particles and geometry made on the GPU have no known size. Name another node with --node, or hide less.', 'NOTHING_TO_SHOW');
    return { parts, omit: stage.parts.filter((part) => !parts.includes(part)).map((part) => part.op), backdrops, bounds };
}

export const sizeOf = ({ min, max }: Box3): [number, number, number] => [round(max.x - min.x), round(max.y - min.y), round(max.z - min.z)];

export function round(value: number, digits = 3): number {
    return Number(value.toFixed(digits)) + 0;
}

export function describePart(part: ScenePart3D) {
    return { node: part.nodes[part.nodes.length - 1], kind: part.kind, size: part.bounds && sizeOf(part.bounds) };
}

/** What a sheet leaves out or cannot vouch for, in words. */
export function subjectNotes(stage: ServerStage3D, { parts, backdrops }: Subject): string[] {
    const notes: string[] = [];
    if (backdrops.length > 0) notes.push(`Left out as ground or backdrop: ${backdrops.map((part) => `${describePart(part).node} ${part.kind} ${sizeOf(part.bounds!).join(' x ')}`).join('; ')}. --backdrop keeps them.`);
    const unmeasured = parts.filter((part) => !part.bounds);
    if (unmeasured.length > 0) notes.push(`${unmeasured.length} part${unmeasured.length === 1 ? ' has' : 's have'} no known size (${[...new Set(unmeasured.map((part) => part.kind))].join(', ')}), so the framing ignores ${unmeasured.length === 1 ? 'it' : 'them'}.`);
    if (stage.unshaped.length > 0) notes.push(`Clay, wireframe and outlines leave out ${stage.unshaped.join(', ')}.`);
    return notes;
}

const isVector = (v: unknown): boolean => typeof v === 'object' && v !== null;

/** A camera from a file: what `motionscript camera` wrote, a camera of the engine's (it has a `type`), or a 3D stage's props (`orbit`, `elevation`, `distance`, `target`, and `lens` or `fov`). */
export function readCamera(file: string): { camera: CameraData3D; size: { width: number; height: number } | null } {
    const json = readJson(file);
    const size = json.size as { width?: number; height?: number } | undefined;
    const from = (json.camera ?? json) as Record<string, unknown>;
    const picture = size?.width && size.height ? { width: size.width, height: size.height } : null;
    if (from.type === undefined && (typeof from.distance === 'number' || typeof from.orbit === 'number')) {
        return { size: picture, camera: stageCamera3D({ orbit: 35, elevation: 20, distance: 8, ...from } as Parameters<typeof stageCamera3D>[0]) };
    }
    if (isVector(from.position) || isVector(from.target) || typeof from.orbit === 'number' || typeof from.distance === 'number') return { size: picture, camera: { type: 'perspective', ...from } as CameraData3D };
    throw new CliError(`${path.basename(file)} holds no camera.`, 'Give the file `motionscript camera` writes, or a 3D stage\'s props: { "orbit": 60, "elevation": 20, "distance": 12, "target": [0, 1, 0], "lens": 50 }.', 'INVALID_CAMERA');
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
        if (typeof json === 'object' && json !== null) return json as Record<string, unknown>;
    } catch (error) {
        throw new CliError(`${path.basename(file)} is not JSON: ${(error as Error).message}`, undefined, 'INVALID_FILE');
    }
    throw new CliError(`${path.basename(file)} is not a JSON object.`, undefined, 'INVALID_FILE');
}
