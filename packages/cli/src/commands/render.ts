import fs from 'node:fs';
import path from 'node:path';
import { parseBitrate } from '@motionscript/server';
import { numberFlag, samplingFlags } from '../args.js';
import type { Context } from '../context.js';
import { drawn } from '../drawn.js';
import { CliError, type Outcome } from '../output.js';
import { withEngine } from '../session.js';
import { checkDocument, formatCheck, tellLeftOut } from './check.js';

const CODECS = ['avc', 'hevc', 'av1', 'vp9'] as const;
type Codec = (typeof CODECS)[number];

/** `--bitrate` in bits per second. A bare `70` is refused: it is 70 bits, and whoever writes it means 70M. */
function bitrateFlag(value: string | undefined): number | undefined {
    if (value === undefined) return undefined;
    const bits = value.trim() === '' ? undefined : parseBitrate(value);
    if (bits === undefined || bits < 1000) {
        throw new CliError(`--bitrate ${JSON.stringify(value)} is too low for a video.`, 'Give it with its unit: 70M is 70 megabits a second, 800k is 800 kilobits.', 'INVALID_OPTION');
    }
    return bits;
}

function slug(name: string): string {
    return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'video';
}

export async function render(ctx: Context): Promise<Outcome> {
    const { flags, cwd } = ctx.inv;
    const codec = flags.codec as Codec | undefined;
    if (codec && !CODECS.includes(codec)) throw new CliError(`--codec must be one of ${CODECS.join(', ')}.`, undefined, 'INVALID_OPTION');
    const quality = flags.quality;
    if (quality && quality !== 'high' && quality !== 'standard') throw new CliError('--quality must be high or standard.', undefined, 'INVALID_OPTION');
    const bitrate = bitrateFlag(flags.bitrate);
    const scale = numberFlag(flags.scale, 'scale');
    const sampling = samplingFlags(flags);
    return withEngine(ctx, async (session) => {
        const { engine, document, project } = session;
        if (!flags.force) {
            const result = await checkDocument(session);
            if (!result.ok) throw new CliError(formatCheck('The document', result), 'Fix the errors (`motionscript check`), or pass --force to render anyway.', 'INVALID_DOCUMENT');
        }
        await tellLeftOut(session);
        const name = (document as { name?: string } | undefined)?.name ?? await engine.projectName();
        const out = path.resolve(cwd, flags.out ?? path.join(project.root, 'out', `${slug(name)}.${codec === 'vp9' ? 'webm' : 'mp4'}`));
        const container = path.extname(out).toLowerCase() === '.webm' ? 'webm' : 'mp4';
        fs.mkdirSync(path.dirname(out), { recursive: true });
        const started = Date.now();
        let shown = -1;
        await engine.renderVideoFile(out, {
            document,
            container,
            codec,
            quality: quality as 'high' | 'standard' | undefined,
            bitrate,
            scale,
            sampling,
            onProgress: (p) => {
                const step = Math.floor(p * 10);
                if (step > shown) {
                    shown = step;
                    ctx.io.err(`Rendering… ${step * 10}%`);
                }
            },
        });
        const bytes = fs.statSync(out).size;
        const seconds = (Date.now() - started) / 1000;
        return drawn(ctx, session, {
            json: { file: out, bytes, container, seconds },
            text: `Rendered ${out} (${(bytes / 1e6).toFixed(1)} MB) in ${seconds.toFixed(1)} s.`,
        });
    });
}
