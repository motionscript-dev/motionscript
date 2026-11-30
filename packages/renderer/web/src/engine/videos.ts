// How the storage adapter opens a video for frame reads. A browser demuxes
// with mediabunny and decodes with WebCodecs; a host without them (Node)
// hands in an opener of its own (ffmpeg).

import { ALL_FORMATS, BlobSource, EncodedPacketSink, Input, type InputVideoTrack, UrlSource, VideoSampleSink } from "mediabunny";
import type { FrameSource } from "./video";

/** Addresses a video is read from in ranges rather than downloaded whole. */
const STREAMABLE = /^https?:/i;

export interface VideoAccess {
    /** The address the source's bytes live at now (a signed one may be re-minted in a long session). */
    address(): string;
    /** The whole file, through the host's byte source. */
    bytes(url: string): Promise<Blob>;
    /** The bytes the host already holds, or `null`. */
    local?(url: string): Promise<Blob | null>;
}

export interface OpenedVideo {
    /** Seconds. */
    duration: number;
    /** Display size, px. */
    width: number;
    height: number;
    frames: FrameSource;
    dispose(): void;
}

export interface VideoOpener {
    open(src: string, access: VideoAccess): Promise<OpenedVideo>;
}

/**
 * mediabunny over WebCodecs. Bytes the host holds are opened as they are.
 * Anything else is read in ranges as frames are asked for, each request at the
 * source's current address, instead of being downloaded whole before the first
 * frame; a server that will not serve ranges gets the whole download.
 */
export const browserVideos: VideoOpener = {
    async open(src, access) {
        const { input, track } = await openInput(src, access);
        const [duration, width, height] = await Promise.all([input.computeDuration(), track.getDisplayWidth(), track.getDisplayHeight()]);
        const sink = new VideoSampleSink(track);
        const packets = new EncodedPacketSink(track);
        return {
            duration,
            width,
            height,
            frames: {
                async *samples(start) {
                    for await (const sample of sink.samples(start)) {
                        yield {
                            timestamp: sample.timestamp,
                            async image() {
                                const frame = sample.toVideoFrame();
                                try {
                                    return await createImageBitmap(frame);
                                } finally {
                                    frame.close();
                                }
                            },
                            close: () => sample.close(),
                        };
                    }
                },
                keyFrameAt: async (time) => (await packets.getKeyPacket(time, { metadataOnly: true }))?.timestamp ?? null,
            },
            dispose: () => input.dispose(),
        };
    },
};

async function openInput(src: string, access: VideoAccess): Promise<{ input: Input; track: InputVideoTrack }> {
    const url = access.address();
    const local = access.local ? await access.local(url).catch(() => null) : null;
    if (!local && STREAMABLE.test(url)) {
        const streamed = new Input({
            source: new UrlSource(url, {
                fetchFn: (_request, init) => fetch(access.address(), init),
                getRetryDelay: (attempts) => (attempts < 2 ? 0.5 : null),
            }),
            formats: ALL_FORMATS,
        });
        const track = await streamed.getPrimaryVideoTrack().catch(() => null);
        if (track) return { input: streamed, track };
        streamed.dispose();
    }
    const input = new Input({ source: new BlobSource(local ?? (await access.bytes(url))), formats: ALL_FORMATS });
    const track = await input.getPrimaryVideoTrack();
    if (!track) {
        input.dispose();
        throw new Error(`loadVideo(${src}): no video track`);
    }
    return { input, track };
}
