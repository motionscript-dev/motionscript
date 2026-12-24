import fs from 'node:fs';
import path from 'node:path';
import { reviewStage3D } from '@motionscript/runtime';
import { encodePng } from '@motionscript/server';
import { numberFlag } from '../args.js';
import type { Context } from '../context.js';
import { CliError, type Outcome } from '../output.js';
import { withEngine } from '../session.js';
import { subjectFlags, withStage } from '../stage.js';

/** `--target 0,1,0`. */
function pointFlag(value: string | undefined): [number, number, number] | undefined {
    if (value === undefined) return undefined;
    const point = value.split(',').map(Number);
    if (point.length !== 3 || !point.every(Number.isFinite)) throw new CliError(`--target must be three numbers like 0,1.5,0 (got ${JSON.stringify(value)}).`, undefined, 'INVALID_OPTION');
    return point as [number, number, number];
}

export async function review(ctx: Context): Promise<Outcome> {
    const { flags, cwd } = ctx.inv;
    const options = {
        ...subjectFlags(ctx),
        look: flags.real ? 'real' as const : 'clay' as const,
        target: pointFlag(flags.target),
        span: numberFlag(flags.span, 'span'),
        scale: numberFlag(flags.scale, 'scale'),
        title: flags.node ?? flags.component,
    };
    return withEngine(ctx, (session) => withStage(ctx, session, async (stage) => {
        const { sheet, report, text, omit } = await reviewStage3D(stage, options);
        const file = path.resolve(cwd, flags.out ?? path.join(session.project.root, 'out', 'review', `${fileName(options.title ?? stage.id)}.png`));
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, encodePng(sheet.data, sheet.width, sheet.height));
        const glb = flags.glb === undefined ? undefined : path.resolve(cwd, flags.glb);
        const left: string[] = [];
        if (glb) {
            const model = stage.glb({ omit });
            fs.mkdirSync(path.dirname(glb), { recursive: true });
            fs.writeFileSync(glb, model.bytes);
            if (model.left.length > 0) left.push(`Not in ${path.basename(glb)}: ${model.left.join(', ')}.`);
        }
        for (const m of session.messages) ctx.io.err(`${m.type}: ${m.text}`);
        return {
            json: { file, ...(glb && { glb }), width: sheet.width, height: sheet.height, ...report, notes: [...report.notes, ...left], messages: session.messages },
            text: [file, ...(glb ? [glb] : []), ...text, ...left].join('\n'),
        };
    }), { withoutDocument: flags.component !== undefined });
}

export function fileName(name: string): string {
    return name.replace(/[^a-z0-9.-]+/gi, '_') || 'stage';
}
