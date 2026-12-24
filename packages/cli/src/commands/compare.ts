import fs from 'node:fs';
import path from 'node:path';
import { checkCompareOptions3D, compareStage3D, type StageMask3D } from '@motionscript/runtime';
import { encodePng } from '@motionscript/server';
import { numberFlag } from '../args.js';
import type { Context } from '../context.js';
import { CliError, type Outcome } from '../output.js';
import { withEngine } from '../session.js';
import { readCamera, readJson, readPicture, subjectFlags, withStage } from '../stage.js';

export async function compare(ctx: Context): Promise<Outcome> {
    const { flags, cwd } = ctx.inv;
    if (flags.reference === undefined) throw new CliError('compare needs the picture to compare with.', 'motionscript compare video.json --reference photo.jpg [--mask mask.png] [--camera points.camera.json]', 'INVALID_OPTION');
    const cols = numberFlag(flags.cols, 'cols');
    const options = {
        ...subjectFlags(ctx),
        reference: readPicture(path.resolve(cwd, flags.reference)),
        mask: flags.mask === undefined ? undefined : readMask(path.resolve(cwd, flags.mask)),
        camera: flags.camera === undefined ? undefined : readCamera(path.resolve(cwd, flags.camera)),
        scale: numberFlag(flags.scale, 'scale'),
        columns: cols === undefined ? undefined : Math.round(cols),
    };
    checkCompareOptions3D(options);
    return withEngine(ctx, (session) => withStage(ctx, session, async (stage) => {
        const { sheet, report, text } = await compareStage3D(stage, options);
        const file = path.resolve(cwd, flags.out ?? path.join(session.project.root, 'out', 'compare', 'compare.png'));
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, encodePng(sheet.data, sheet.width, sheet.height));
        for (const m of session.messages) ctx.io.err(`${m.type}: ${m.text}`);
        return {
            json: { file, width: sheet.width, height: sheet.height, ...report, messages: session.messages },
            text: [file, ...text].join('\n'),
        };
    }), { withoutDocument: flags.component !== undefined });
}

/** A picture, or `{ "outline": [[[x, y], …]] }` traced in the reference's pixels. */
function readMask(file: string): StageMask3D {
    if (path.extname(file).toLowerCase() !== '.json') return readPicture(file);
    const { outline } = readJson(file);
    const closed = Array.isArray(outline) && outline.length > 0 && outline.every((ring) => Array.isArray(ring) && ring.length > 2 && ring.every((p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite)));
    if (!closed) throw new CliError(`${path.basename(file)} holds no outline.`, 'Write closed lines of pixels in the reference: { "outline": [[[412, 288], [640, 290], [655, 900]]] }.', 'INVALID_MASK');
    return { outline: outline as [number, number][][] };
}
