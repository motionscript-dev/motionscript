import fs from 'node:fs';
import path from 'node:path';
import { checkCompareOptions3D, compareStage3D, type Stage3D } from '@motionscript/runtime';
import { encodePng } from '@motionscript/server';
import { numberFlag, regionFlag } from '../args.js';
import type { Context } from '../context.js';
import { drawn } from '../drawn.js';
import { CliError, type Outcome } from '../output.js';
import { readPhotos } from '../photos.js';
import { withEngine, type EngineSession } from '../session.js';
import { subjectFlags, withStage } from '../stage.js';

const USAGE = 'motionscript compare video.json --reference photo.jpg [--mask mask.png] [--camera points.camera.json]';

export async function compare(ctx: Context): Promise<Outcome> {
    const { flags, cwd } = ctx.inv;
    const cols = numberFlag(flags.cols, 'cols');
    const options = {
        ...subjectFlags(ctx),
        photos: readPhotos(ctx, 'compare', USAGE),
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
        return drawn(ctx, session, {
            json: { files: files.map(({ file }) => file), ...report, ...(moment && { time: moment.time, track: moment.track }), photos: report.photos.map((photo, i) => ({ ...files[i], ...photo })) },
            text: [...files.map(({ file }) => file), ...(moment ? [moment.text] : []), ...text].join('\n'),
        });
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
