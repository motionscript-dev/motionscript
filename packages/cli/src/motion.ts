import type { MotionScriptServerEngine } from '@motionscript/server';
import type { CheckIssue } from './commands/check.js';
import { clipAt, timedClips } from './frames.js';
import { commandHolds, DEAD_STRETCH, END_CARD, holdIssue, type Hold } from './layout-lint.js';
import { decodePng } from './png.js';

/** Width the clip is rendered at: enough to see a heading arrive, small enough to render every tenth of a second. */
const SAMPLE_WIDTH = 160;
/** Side of a tile, in sample pixels: a change is measured per tile, so a small entrance is not averaged away. */
const TILE = 8;
/**
 * The largest change in any tile's mean luma (0-255) that still reads as a hold. Measured at 160 px: a 3 % scale
 * drift over 4 s peaks near 9, a 36 px label fading in over 0.4 s at 19, a 96 px heading at 59.
 */
const STILL = 18;
/** Each sample is compared with the frames this far back, and the closest one counts: a pulse or a wiggle repeating within it reads as still. */
const LAG = [0.7, 1.3] as const;

/** Per sample, the mean luma of each tile. */
export function tileMeans(width: number, height: number, rgba: Uint8Array, tile = TILE): Float64Array {
    const across = Math.ceil(width / tile);
    const sums = new Float64Array(across * Math.ceil(height / tile));
    const counts = new Float64Array(sums.length);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const o = (y * width + x) * 4;
            const k = Math.floor(y / tile) * across + Math.floor(x / tile);
            sums[k] += 0.2126 * rgba[o] + 0.7152 * rgba[o + 1] + 0.0722 * rgba[o + 2];
            counts[k]++;
        }
    }
    return sums.map((s, k) => s / counts[k]);
}

/**
 * The stretches, in seconds, where every sample looks like one from 0.7-1.3 s before it (no tile's mean luma moved by
 * `STILL` or more), longer than 2.5 s, up to `until`. A stretch starts 0.7 s before its first still sample, the frame
 * it matched, and each edge sits halfway to the sample on its other side, where the change happened.
 */
export function stillStretches(samples: ReadonlyArray<{ time: number; tiles: Float64Array }>, until: number): Array<[number, number]> {
    const changed = (a: Float64Array, b: Float64Array) => {
        let most = 0;
        for (let k = 0; k < a.length; k++) most = Math.max(most, Math.abs(a[k] - b[k]));
        return most;
    };
    const still = samples.map((s, i) => {
        let least = Infinity;
        for (let j = i - 1; j >= 0 && s.time - samples[j].time <= LAG[1] + 1e-9; j--) {
            if (s.time - samples[j].time >= LAG[0] - 1e-9) least = Math.min(least, changed(s.tiles, samples[j].tiles));
        }
        return least < STILL;
    });
    const out: Array<[number, number]> = [];
    let first = -1;
    const half = samples.length > 1 ? (samples[1].time - samples[0].time) / 2 : 0;
    const close = (last: number) => {
        const from = Math.max(samples[0].time, samples[first].time - LAG[0] - half);
        const to = Math.min(samples[last].time + half, until);
        if (to - from > DEAD_STRETCH + 1e-9) out.push([from, to]);
    };
    for (let i = 0; i < samples.length; i++) {
        if (still[i] && first < 0) first = i;
        if (!still[i] && first >= 0) {
            close(i - 1);
            first = -1;
        }
    }
    if (first >= 0) close(samples.length - 1);
    return out;
}

/**
 * `check --motion`: renders the whole timeline small, every tenth of a second, and warns where the picture holds
 * for more than 2.5 s whatever the commands say: a drift under the whole clip keeps every command running through
 * a hold the eye still sees. A still, and a stretch the command check already reported, are left out.
 */
export async function motionIssues(engine: MotionScriptServerEngine, document: unknown): Promise<CheckIssue[]> {
    const timeline = await engine.timeline({ document });
    const { fps, width, totalFrames } = timeline;
    if (totalFrames <= 1) return [];
    const clips = timedClips(document, timeline);
    const step = Math.max(1, Math.round(fps / 10));
    const frames: number[] = [];
    for (let f = 0; f < totalFrames; f += step) frames.push(f);
    const images = await engine.renderImages({ document, frames, scale: Math.min(1, SAMPLE_WIDTH / width) });
    const samples = images.map((image, i) => {
        const png = decodePng(Buffer.from(image.bytes));
        return { time: frames[i] / fps, tiles: tileMeans(png.width, png.height, png.data) };
    });
    const known = commandHolds(clips, fps);
    const issues: CheckIssue[] = [];
    for (const [from, to] of stillStretches(samples, totalFrames / fps - END_CARD)) {
        const hold: Hold | null = (() => {
            const a = Math.round(from * fps);
            const b = Math.round(to * fps);
            const clip = clipAt(clips, Math.floor((a + b) / 2));
            return clip ? { clip, from: a, to: b } : null;
        })();
        if (!hold || hold.clip.kind === 'still') continue;
        if (known.some((k) => k.clip === hold.clip && k.from < hold.to && hold.from < k.to)) continue;
        issues.push(holdIssue(hold, fps));
    }
    return issues;
}
