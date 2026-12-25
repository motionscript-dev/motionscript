import fs from 'node:fs';
import path from 'node:path';
import { composeSheet } from '@motionscript/runtime';
import { encodePng } from '@motionscript/server';
import { numberFlag } from '../args.js';
import type { Context } from '../context.js';
import { drawn } from '../drawn.js';
import { clipAt, issuePath, secondsLabel, settleFrames, timedClips } from '../frames.js';
import { CliError, type Outcome } from '../output.js';
import { decodePng } from '../png.js';
import { withEngine } from '../session.js';
import { checkDocument, formatCheck, tellLeftOut } from './check.js';

/** Frames per sheet: a picture an agent or a person can take in at once. */
const ROWS_PER_SHEET = 6;

export interface FilmstripCell {
    frame: number;
    time: number;
    /** The topmost track drawing the frame, or `null` where none is. */
    track: string | null;
    /** Why this frame is on the sheet: `every 0.5s`, `track intro starts`, `commands[3] settles`; several joined by `; `. */
    reason: string;
    x: number;
    y: number;
    w: number;
    h: number;
}

export interface FilmstripSheet {
    file: string;
    cells: FilmstripCell[];
}

/** `2.5`, `2.5s` or `90f`. */
function timeFlag(value: string | undefined, name: string, fps: number): number | undefined {
    if (value === undefined) return undefined;
    const raw = value.trim().toLowerCase();
    const frame = raw.endsWith('f') ? Number(raw.slice(0, -1)) : Number(raw.replace(/s$/, '')) * fps;
    if (!Number.isFinite(frame) || frame < 0) throw new CliError(`--${name} must be a time like 2.5s or a frame like 90f (got ${JSON.stringify(value)}).`, undefined, 'INVALID_OPTION');
    return Math.round(frame);
}

export async function filmstrip(ctx: Context): Promise<Outcome> {
    const { flags, cwd } = ctx.inv;
    return withEngine(ctx, async (session) => {
        const { engine, document, project } = session;
        if (!flags.force) {
            const result = await checkDocument(session);
            if (!result.ok) throw new CliError(formatCheck('The document', result), 'Fix the errors (`motionscript check`), or pass --force to render anyway.', 'INVALID_DOCUMENT');
        }
        await tellLeftOut(session);
        const timeline = await engine.timeline({ document });
        const { fps } = timeline;
        const last = Math.max(0, timeline.totalFrames - 1);
        const every = numberFlag(flags.every, 'every') ?? 0.5;
        const scale = numberFlag(flags.scale, 'scale') ?? 0.2;
        const cols = Math.round(numberFlag(flags.cols, 'cols') ?? 4);
        const from = Math.min(timeFlag(flags.from, 'from', fps) ?? 0, last);
        const to = Math.min(timeFlag(flags.to, 'to', fps) ?? last, last);
        if (to < from) throw new CliError(`--to (${secondsLabel(to, fps)}) is before --from (${secondsLabel(from, fps)}).`, undefined, 'INVALID_OPTION');

        const reasons = new Map<number, string[]>();
        const add = (frame: number, reason: string) => {
            if (frame < from || frame > to) return;
            const list = reasons.get(frame) ?? [];
            if (!list.includes(reason)) list.push(reason);
            reasons.set(frame, list);
        };
        for (let step = 0; ; step++) {
            const frame = from + Math.round(step * every * fps);
            if (frame > to) break;
            add(frame, `every ${every}s`);
        }
        const clips = timedClips(document, timeline);
        for (const clip of clips) {
            if (clip.kind === 'audio') continue;
            add(clip.start, `track ${clip.id} starts`);
            add(Math.min(clip.end - 1, last), `track ${clip.id} ends`);
            for (const settle of settleFrames(clip, fps)) add(settle.frame, `${issuePath(clip, `commands[${settle.command}]`)} settles`);
        }
        const frames = [...reasons.keys()].sort((a, b) => a - b);

        const outDir = path.resolve(cwd, flags.out ?? path.join(project.root, 'out', 'filmstrip'));
        fs.mkdirSync(outDir, { recursive: true });
        for (const stale of fs.readdirSync(outDir)) if (/^filmstrip-\d+\.png$/.test(stale)) fs.rmSync(path.join(outDir, stale));

        const perSheet = cols * ROWS_PER_SHEET;
        const sheets: FilmstripSheet[] = [];
        for (let first = 0; first < frames.length; first += perSheet) {
            const batch = frames.slice(first, first + perSheet);
            const images = await engine.renderImages({ document, frames: batch, scale, format: 'png' });
            const { sheet, cells } = composeSheet(
                images.map((image) => ({ image: decodePng(image.bytes), label: `${image.frame}f ${secondsLabel(image.frame, fps)}` })),
                cols,
            );
            const file = path.join(outDir, `filmstrip-${sheets.length + 1}.png`);
            fs.writeFileSync(file, encodePng(sheet.data, sheet.width, sheet.height));
            sheets.push({
                file,
                cells: batch.map((frame, i) => ({
                    frame,
                    time: Number((frame / fps).toFixed(3)),
                    track: clipAt(clips, frame)?.id ?? null,
                    reason: reasons.get(frame)!.join('; '),
                    ...cells[i],
                })),
            });
        }
        return drawn(ctx, session, {
            json: { sheets, fps, totalFrames: timeline.totalFrames, scale },
            text: [
                ...sheets.map((s) => `${s.file}: ${s.cells.length} frames, ${s.cells.map((c) => c.frame).join(', ')}`),
                `${frames.length} frames of ${timeline.totalFrames} at ${fps} fps.`,
            ].join('\n'),
        });
    });
}
