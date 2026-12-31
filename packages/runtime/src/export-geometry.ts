import { samplesAsked, samplesWritten, type FrameSampling, type ProjectDocument, type Size2D } from "@motionscript/core";

/** Frames are drawn at twice the output and averaged down unless asked otherwise. */
export const DEFAULT_SUPERSAMPLE = 2;

/** From this many subframes their sub-pixel jitter antialiases as well as supersampling would, at a quarter of the work. */
const JITTER_ANTIALIASES = 4;

/** `supersample` as asked, else the default: 1 once every frame has samples enough, asked for or its scenes' own, for their jitter to antialias. */
export function exportSupersample(supersample: number | undefined, sampling: FrameSampling | undefined, project: ProjectDocument): number {
    if (supersample !== undefined) return supersample;
    return Math.max(samplesAsked(sampling), samplesWritten(project)) >= JITTER_ANTIALIASES ? 1 : DEFAULT_SUPERSAMPLE;
}
/** AAC, Opus and MP3, in bits per second. */
export const DEFAULT_AUDIO_BITRATE = 192_000;

/** Bits per pixel per frame for the default bitrate. Motion graphics (hard glyph edges, flat fields, noise-free gradients) compress worse than camera footage, so this is well above a streaming preset. */
const BITS_PER_PIXEL = 0.2;
/** Floor, so a tiny viewport still gets enough bits to be legible. */
const MIN_VIDEO_BITRATE = 2_000_000;
/** Ceiling: past it the returns are gone and AVC levels start excluding hardware decoders (4K60 lands here; level 5.1 allows 240 Mbps). */
const MAX_VIDEO_BITRATE = 100_000_000;

/** Default video bitrate scaled by **both** axes: resolution-only quality presets halve the bits per frame when the frame rate doubles (clean stills, mushy video). */
export function motionGraphicsBitrate(width: number, height: number, fps: number): number {
    const raw = width * height * fps * BITS_PER_PIXEL;
    return Math.round(Math.min(MAX_VIDEO_BITRATE, Math.max(MIN_VIDEO_BITRATE, raw)));
}

/** Seconds between key frames: shorter than encoders' usual 2 because an inter frame carries its reference's error (flat synthetic backgrounds shimmer less), and it halves seek granularity. A split export cuts on these. */
export const DEFAULT_KEY_FRAME_INTERVAL = 1;

/** A host's quality setting: `high` is {@link motionGraphicsBitrate}, `standard` half of it. */
export type ExportQuality = "standard" | "high";
export type ExportVideoCodec = "avc" | "hevc" | "vp9" | "av1" | "vp8";

const QUALITY_FACTOR: Record<ExportQuality, number> = { standard: 0.5, high: 1 };
/** Bits an encoder needs for the same picture, relative to H.264. */
const CODEC_EFFICIENCY: Record<ExportVideoCodec, number> = { avc: 1, hevc: 0.6, vp9: 0.6, av1: 0.4, vp8: 1.2 };

/** The bitrate a quality level encodes at, the same on every platform so a file is the same size whichever exported it. */
export function exportBitrate(quality: ExportQuality, width: number, height: number, fps: number, codec: ExportVideoCodec = "avc"): number {
    const raw = width * height * fps * BITS_PER_PIXEL * QUALITY_FACTOR[quality] * CODEC_EFFICIENCY[codec];
    return Math.round(Math.min(MAX_VIDEO_BITRATE, Math.max(MIN_VIDEO_BITRATE, raw)));
}

/** Longest axis the render surface may reach: a 4K export at `supersample: 2` already draws 8K frames, and 8192 is WebGPU's default `maxTextureDimension2D`. */
export const MAX_RENDER_AXIS = 8192;

export function evenUp(n: number): number {
    const rounded = Math.round(n);
    return rounded % 2 === 0 ? rounded : rounded + 1;
}

/** How far the frame can be supersampled at this output size; reduced rather than refused, since a slightly softer file beats no file. */
export function fittedSupersample(requested: number, output: { width: number; height: number }): number {
    const longest = Math.max(output.width, output.height);
    let factor = Math.max(1, Math.round(requested));
    while (factor > 1 && longest * factor > MAX_RENDER_AXIS) factor--;
    return factor;
}

/** The encoded size, rounded up to even, and how far each frame is supersampled. */
export function exportGeometry(viewport: Size2D, scale: number, supersample: number) {
    // Every block-based codec works in macroblocks, so an odd dimension is
    // padded by the encoder with a smeared strip that was never drawn.
    const output = { width: evenUp(viewport.width * scale), height: evenUp(viewport.height * scale) };
    const oversample = fittedSupersample(supersample, output);
    return { output, oversample, renderScale: scale * oversample };
}
