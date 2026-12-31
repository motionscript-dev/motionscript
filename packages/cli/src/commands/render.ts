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

/** Pictures drawn before the next are asked for, so a long timeline is never held in memory. */
const BATCH = 16;

/** Where frame `index` of `count` goes: `title.png` gives `title-0000.png`, as many digits as they need. */
function frameFile(out: string, index: number, count: number): string {
    return `${out.slice(0, -path.extname(out).length)}-${String(index).padStart(Math.max(4, String(count - 1).length), '0')}${path.extname(out)}`;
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
    const { transparent } = flags;
    const asked = flags.out === undefined ? '' : path.extname(flags.out).toLowerCase();
    if (transparent && asked === '.mp4') throw new CliError('An MP4 has no alpha channel.', 'With --transparent write a .webm, or .png for a picture of every frame.', 'INVALID_OPTION');
    if (transparent && codec && codec !== 'vp9') throw new CliError(`A see-through video is VP9, not ${codec}.`, 'Leave --codec out with --transparent.', 'INVALID_OPTION');
    if (asked === '.png' && (codec || quality || bitrate !== undefined)) throw new CliError('Pictures of every frame take no --codec, --quality or --bitrate.', undefined, 'INVALID_OPTION');
    return withEngine(ctx, async (session) => {
        const { engine, document, project } = session;
        if (!flags.force) {
            const result = await checkDocument(session);
            if (!result.ok) throw new CliError(formatCheck('The document', result), 'Fix the errors (`motionscript check`), or pass --force to render anyway.', 'INVALID_DOCUMENT');
        }
        await tellLeftOut(session);
        const name = (document as { name?: string } | undefined)?.name ?? await engine.projectName();
        const out = path.resolve(cwd, flags.out ?? path.join(project.root, 'out', `${slug(name)}.${codec === 'vp9' || transparent ? 'webm' : 'mp4'}`));
        const container = path.extname(out).toLowerCase() === '.webm' ? 'webm' : 'mp4';
        fs.mkdirSync(path.dirname(out), { recursive: true });
        const started = Date.now();
        let shown = -1;
        const onProgress = (p: number) => {
            const step = Math.floor(p * 10);
            if (step > shown) {
                shown = step;
                ctx.io.err(`Rendering… ${step * 10}%`);
            }
        };
        if (path.extname(out).toLowerCase() === '.png') {
            const { totalFrames } = await engine.timeline({ document });
            for (let from = 0; from < totalFrames; from += BATCH) {
                const frames = Array.from({ length: Math.min(BATCH, totalFrames - from) }, (_, i) => from + i);
                const images = await engine.renderImages({ document, frames, scale, sampling, transparent, format: 'png' });
                images.forEach((image, i) => fs.writeFileSync(frameFile(out, frames[i], totalFrames), image.bytes));
                onProgress((from + frames.length) / totalFrames);
            }
            const [first, last] = [0, totalFrames - 1].map((i) => frameFile(out, i, totalFrames));
            const took = (Date.now() - started) / 1000;
            return drawn(ctx, session, {
                json: { first, last, frames: totalFrames, container: 'png', seconds: took },
                text: `Rendered ${totalFrames} pictures, ${first} to ${last}, in ${took.toFixed(1)} s.`,
            });
        }
        await engine.renderVideoFile(out, {
            document,
            container,
            codec,
            quality: quality as 'high' | 'standard' | undefined,
            bitrate,
            scale,
            sampling,
            transparent,
            onProgress,
        });
        const bytes = fs.statSync(out).size;
        const seconds = (Date.now() - started) / 1000;
        return drawn(ctx, session, {
            json: { file: out, bytes, container, seconds },
            text: `Rendered ${out} (${(bytes / 1e6).toFixed(1)} MB) in ${seconds.toFixed(1)} s.`,
        });
    });
}
