// The alpha channel of a video, both ways. WebCodecs has none: a WebM holds the alpha as a second picture beside the
// colour, which mediabunny muxes and hands out again.

import { type EncodedPacketSink, type InputVideoTrack, VideoSample } from "mediabunny";
import type { ReaderSample } from "@motionscript/renderer";

const BT709 = { primaries: "bt709", transfer: "bt709", matrix: "bt709", fullRange: false } as const;

/**
 * What is on a canvas, as samples with an alpha channel at the output size. The colours are taken off their alpha and
 * converted here: whether a `VideoFrame` of a canvas carries them multiplied depends on the canvas.
 */
export class SeeThroughFrames {
    private readonly ctx: OffscreenCanvasRenderingContext2D;

    constructor(private readonly canvas: HTMLCanvasElement, private readonly size: { width: number; height: number }) {
        this.ctx = new OffscreenCanvas(size.width, size.height).getContext("2d", { willReadFrequently: true })!;
        this.ctx.imageSmoothingQuality = "high";
        this.ctx.globalCompositeOperation = "copy";
    }

    take(timestamp: number, duration: number): VideoSample {
        const { width, height } = this.size;
        this.ctx.drawImage(this.canvas, 0, 0, width, height);
        return new VideoSample(i420a(this.ctx.getImageData(0, 0, width, height).data, width, height), {
            format: "I420A", codedWidth: width, codedHeight: height, timestamp, duration, colorSpace: BT709,
        });
    }
}

/**
 * Straight RGBA of an even size as BT.709 4:2:0 planes: Y, U, V, alpha. A pixel nothing is on takes the colour beside
 * it, or the encoder would bleed black into the edges next to it.
 */
export function i420a(rgba: Uint8ClampedArray, width: number, height: number): Uint8Array {
    const luma = width * height, chroma = luma / 4, half = width / 2;
    const out = new Uint8Array(luma * 2 + chroma * 2);
    for (let y = 0; y < height; y += 2) {
        let r = 0, g = 0, b = 0;
        for (let x = 0; x < width; x += 2) {
            const at = y * width + x;
            let sumR = 0, sumG = 0, sumB = 0, sumA = 0;
            for (let k = 0; k < 4; k++) {
                const i = (at + (k & 1) + (k >> 1) * width) * 4, a = rgba[i + 3]!;
                sumR += rgba[i]! * a; sumG += rgba[i + 1]! * a; sumB += rgba[i + 2]! * a; sumA += a;
            }
            if (sumA > 0) { r = sumR / sumA; g = sumG / sumA; b = sumB / sumA; }
            const mean = 0.2126 * r + 0.7152 * g + 0.0722 * b;
            for (let k = 0; k < 4; k++) {
                const to = at + (k & 1) + (k >> 1) * width, i = to * 4, a = rgba[i + 3]!;
                const own = a > 0 ? 0.2126 * rgba[i]! + 0.7152 * rgba[i + 1]! + 0.0722 * rgba[i + 2]! : mean;
                out[to] = 16.5 + own * (219 / 255);
                out[luma + chroma * 2 + to] = a;
            }
            const c = luma + (y / 2) * half + x / 2;
            out[c] = 128.5 + (b - mean) * (224 / 255 / 1.8556);
            out[c + chroma] = 128.5 + (r - mean) * (224 / 255 / 1.5748);
        }
    }
    return out;
}

/**
 * The samples of a track with an alpha channel from `start` on, the one showing then first. mediabunny's own reader
 * merges the two pictures at the decoder's padded width, which garbles every size that is not already a multiple of it.
 */
export async function* seeThroughSamples(track: InputVideoTrack, packets: EncodedPacketSink, start: number): AsyncGenerator<ReaderSample, void, unknown> {
    let held: SeeThroughSample | undefined;
    try {
        for await (const sample of pairs(track, packets, start)) {
            if (sample.timestamp <= start) {
                held?.close();
                held = sample;
                continue;
            }
            const showing = held;
            held = sample;
            if (showing) yield showing;
            held = undefined;
            yield sample;
        }
        const last = held;
        held = undefined;
        if (last) yield last;
    } finally {
        held?.close();
    }
}

/** Packets decoded ahead of the sample asked for. */
const AHEAD = 4;

/** Each picture with its alpha, from the key frame before `start`. */
async function* pairs(track: InputVideoTrack, packets: EncodedPacketSink, start: number): AsyncGenerator<SeeThroughSample, void, unknown> {
    const config = await track.getDecoderConfig();
    const first = await packets.getKeyPacket(start) ?? await packets.getFirstPacket();
    if (!config || !first) return;

    let wake = () => { };
    let failed: unknown;
    let flushed = false;
    const fail = (error: unknown) => { failed ??= error; wake(); };
    const open = () => {
        const frames: VideoFrame[] = [];
        const decoder = new VideoDecoder({ output: (frame) => { frames.push(frame); wake(); }, error: fail });
        decoder.ondequeue = () => wake();
        decoder.configure(config);
        return { frames, decoder };
    };
    const color = open(), alpha = open();
    /** The times of the packets that came with an alpha. */
    const withAlpha = new Set<number>();
    const source = packets.packets(first);
    let ended = false;
    try {
        for (;;) {
            if (failed) throw failed;
            const next = color.frames[0];
            const paired = next !== undefined && withAlpha.has(next.timestamp);
            while (paired && alpha.frames[0] && alpha.frames[0].timestamp < next.timestamp) alpha.frames.shift()!.close();
            if (next && (!paired || alpha.frames[0] || flushed)) {
                color.frames.shift();
                withAlpha.delete(next.timestamp);
                yield new SeeThroughSample(next, paired ? alpha.frames.shift() : undefined);
            } else if (flushed) {
                return;
            } else if (!ended && color.frames.length + color.decoder.decodeQueueSize + alpha.decoder.decodeQueueSize < AHEAD) {
                const { value: packet } = await source.next();
                if (!packet) {
                    ended = true;
                    Promise.all([color.decoder.flush(), alpha.decoder.flush()]).then(() => { flushed = true; wake(); }, fail);
                    continue;
                }
                if (packet.sideData.alpha) {
                    withAlpha.add(packet.microsecondTimestamp);
                    alpha.decoder.decode(packet.alphaToEncodedVideoChunk());
                }
                color.decoder.decode(packet.toEncodedVideoChunk());
            } else {
                await new Promise<void>((resolve) => { wake = resolve; });
            }
        }
    } finally {
        void source.return(undefined);
        for (const { frames, decoder } of [color, alpha]) {
            frames.forEach((frame) => frame.close());
            if (decoder.state !== "closed") decoder.close();
        }
    }
}

class SeeThroughSample implements ReaderSample {
    readonly timestamp: number;

    constructor(private readonly color: VideoFrame, private readonly alpha: VideoFrame | undefined) {
        this.timestamp = color.timestamp / 1e6;
    }

    async image(): Promise<ImageBitmap> {
        const { color, alpha } = this;
        if (!alpha) return createImageBitmap(color);
        const { displayWidth: width, displayHeight: height } = color;
        const ctx = new OffscreenCanvas(width, height).getContext("2d", { willReadFrequently: true })!;
        ctx.drawImage(color, 0, 0, width, height);
        const picture = ctx.getImageData(0, 0, width, height);
        const planes = new Uint8Array(alpha.allocationSize());
        const [{ offset, stride }] = await alpha.copyTo(planes) as [PlaneLayout];
        const { width: w, height: h } = alpha.visibleRect!;
        for (let y = 0; y < height; y++) {
            const row = offset + Math.min(h - 1, Math.floor((y * h) / height)) * stride;
            for (let x = 0; x < width; x++) picture.data[(y * width + x) * 4 + 3] = planes[row + Math.floor((x * w) / width)]!;
        }
        return createImageBitmap(picture);
    }

    close(): void {
        this.color.close();
        this.alpha?.close();
    }
}
