import type { Alignment } from "@/attributes/layout/alignment";
import type { InsetsResolved } from "@/attributes/layout/insets";
import type { Vector2 } from "@/attributes/layout/vector2";
import { resolveAudioEffects, type AudioEffectsInput } from "@/attributes/audio/effects/chain";
import { integrateSpeedToClipTime, isRamp, sampleRamp, sourceTimeAtClipElapsed, type Param, type Ramp } from "@/attributes/audio/ramp";
import type { AudioEffect } from "@/attributes/audio/effects/union";
import type { ImageFit, ImageMatrix, ImageCrop } from "@/attributes/shape/fill/implementations/image";
import { sourceTimeFor, type VideoFillProp, type VideoFillResolved } from "@/attributes/shape/fill/implementations/video";
import { resolveFill, UNSET_MEDIA_FILL } from "@/attributes/shape/fill/registry";
import type { FillProp } from "@/attributes/shape/fill/union";
import { resolveChainAdjustments, type VideoAdjustment } from "@/attributes/shape/filters/chain";
import { lerpMediaPreset, resolveMediaPreset, type MediaPresetResolved, type VideoPresetProp } from "@/attributes/shape/fill/media-preset";
import type { MediaAdjustment, VideoOnlyAdjustment } from "@/attributes/shape/filters/union";
import { lerpFilterArray, type AnyFilter } from "@/attributes/shape/filters/registry";
import { Graphics2D } from "@/render/graphics2d";
import type { NodeOf, Values } from "@/components/factory/api";
import { component2d } from "@/components/factory/component2d";
import { Types } from "@/components/factory/types";
import * as Corners from "@/components/modules/corners";
import * as Flow from "@/components/modules/flow";
import * as Paint from "@/components/modules/paint";
import { internalsOf } from "@/components/factory/views";
import type { RectProps } from "@/components/builtins/geometry/geometry";

/** Video: a rect painted with a playing picture under its fill, plus the picture's sound. Sound plays from `play`; a `video` row with no `play` gets one per segment, or one over its span while it plays. */

const video = {
    src: Types.custom<string | undefined>(undefined),
    fit: Types.custom<ImageFit | undefined>(undefined),
    crop: Types.insets,
    zoom: 1,
    anchor: Types.alignment,
    matrix: Types.custom<ImageMatrix | undefined>(undefined),
    filters: Types.custom<VideoAdjustment, AnyFilter[]>([] as never, {
        resolve: (v) => resolveChainAdjustments(v),
        lerp: lerpFilterArray,
    }),
    preset: Types.custom<VideoPresetProp | undefined, GradeResolved | undefined>(undefined, {
        resolve: (v) => resolveMediaPreset(v),
        lerp: (a, b, t) => lerpMediaPreset(a, b, t),
    }),
    playing: true,
    timestamp: Types.custom<number | null | undefined>(undefined),
    trimStart: Types.custom<number | undefined>(undefined),
    trimEnd: Types.custom<number | undefined>(undefined),
    speed: Types.custom<number | undefined>(undefined),
    loop: Types.custom<"forward" | "reverse" | "none" | undefined>(undefined),
    duration: Types.custom<number | undefined>(undefined),
    volume: 1,
    muted: false,
    audioEffects: Types.custom<AudioEffectsInput, AudioEffect[]>([] as never, { resolve: (v) => resolveAudioEffects(v) }),
    bus: Types.custom<string | undefined>(undefined),
    segments: Types.custom<readonly VideoSegment[]>([]),
};

type GradeResolved = MediaPresetResolved<MediaAdjustment | VideoOnlyAdjustment>;

/** What the picture is graded with: `filters` first, then the preset's chain, the whole chain mixed at the preset's `intensity`. `undefined` when ungraded, the renderer's cheaper path. */
function gradeOf(filters: readonly AnyFilter[], preset: GradeResolved | undefined): VideoFillProp["preset"] {
    if (!preset) return filters.length > 0 ? { adjustments: filters as never } : undefined;
    return { adjustments: [...filters, ...preset.adjustments] as never, intensity: preset.intensity };
}

type VideoState = Values<typeof video> & { readonly crop: InsetsResolved; readonly anchor: Alignment };

/**
 * The source second a schedule shows at `elapsed`: the last segment begun is the one reading, and after it ends
 * its last frame holds. A segment reads from its own `from`, so Plays may jump; one with neither `to` nor `loop`
 * keeps the node's trim and loop on top, as a schedule always did.
 */
function scheduledTimestamp(s: VideoState, elapsed: number): number | undefined {
    if (s.segments.length === 0) return undefined;
    let segment = s.segments[0];
    let local = 0;
    for (const next of s.segments) {
        if (elapsed <= next.at) break;
        segment = next;
        local = Math.min(elapsed - next.at, next.duration);
    }
    const end = segment.to ?? s.trimEnd ?? Infinity;
    const length = end - segment.from;
    const speed = segment.speed ?? s.speed ?? 1;
    if (segment.loop && Number.isFinite(length) && length > 0) {
        if (!isRamp(speed)) return segment.from + ((local * speed) % length);
        return segment.from + sourcePlayed(speed, length, local % integrateSpeedToClipTime(speed, length));
    }
    const played = sourcePlayed(speed, length, local);
    if (segment.to !== undefined || segment.loop !== undefined) return Math.min(segment.from + played, end);
    const start = s.trimStart ?? 0;
    return sourceTimeFor(segment.from - start + played, start, s.trimEnd ?? Infinity, s.loop, s.duration);
}

/** Source seconds `local` seconds of a segment play through at `speed`, a ramp placed on `length` source seconds (or on its own keys' span when that is unbounded), holding its last rate past its end. */
function sourcePlayed(speed: Param, length: number, local: number): number {
    if (!isRamp(speed)) return local * speed;
    const span = Number.isFinite(length) && length > 0 ? length : rampSpan(speed);
    const pass = integrateSpeedToClipTime(speed, span);
    if (local <= pass) return sourceTimeAtClipElapsed(speed, span, local);
    return span + (local - pass) * Math.max(1e-6, sampleRamp(speed, span, span, 1));
}

function rampSpan(ramp: Ramp): number {
    return Math.max(1, ...ramp.keys.map((key) => ("at" in key && key.at !== undefined ? key.at : 0)));
}

const pictures = new WeakMap<object, {
    readonly key: string;
    readonly filters: readonly AnyFilter[];
    readonly preset: GradeResolved | undefined;
    readonly fill: VideoFillResolved;
}>();

/** The frame to paint, resolved once per change of what it depends on. */
function pictureOf(host: object, s: VideoState, elapsed: number): VideoFillResolved | null {
    if (!s.src) {
        pictures.delete(host);
        return null;
    }
    const scheduled = scheduledTimestamp(s, elapsed);
    const crop = s.crop;
    const anchor = s.anchor as unknown as Vector2;
    const key = [
        s.src, s.fit ?? "", s.zoom, s.playing ? 1 : 0, crop.left, crop.right, crop.top, crop.bottom, anchor.x, anchor.y,
        s.timestamp ?? "", s.trimStart ?? "", s.trimEnd ?? "", s.speed ?? "", s.loop ?? "", s.duration ?? "", scheduled ?? "",
    ].join("|");
    const kept = pictures.get(host);
    // The grade by identity: a resolved value is a new object exactly when it changed (an edit, a tween frame).
    if (kept && kept.key === key && kept.filters === s.filters && kept.preset === s.preset) return kept.fill;
    const prop: VideoFillProp = {
        type: "video", src: s.src, fit: s.fit, crop: s.crop, zoom: s.zoom, anchor: s.anchor, matrix: s.matrix,
        preset: gradeOf(s.filters, s.preset), playing: s.playing, timestamp: s.timestamp ?? scheduled,
        trimStart: s.trimStart, trimEnd: s.trimEnd, speed: s.speed, loop: s.loop, duration: s.duration,
    };
    const fill = resolveFill(prop as FillProp) as VideoFillResolved;
    pictures.set(host, { key, filters: s.filters, preset: s.preset, fill });
    return fill;
}

export const Video = component2d({
    key: "video",
    state: { ...Paint.state, ...Flow.state, ...Corners.state, ...video },
    commands: {
        ...Paint.commands,
        ...Flow.commands,
        /** Its sound: from `from` in the source for a segment (to `to`, looping that span with `loop`), or as it plays. Cut when the command ends. `speed` and `volume` take ramps, `speed` over source seconds after `from`, `volume` over the command's own. */
        play: {
            args: {
                from: Types.custom<number | undefined>(undefined),
                to: Types.custom<number | undefined>(undefined),
                loop: Types.custom<boolean | undefined>(undefined),
                volume: Types.custom<Param | undefined>(undefined),
                speed: Types.custom<Param | undefined>(undefined),
            },
            run: (timeline, state) => {
                const s = state as unknown as VideoState;
                const segment = timeline.args.from !== undefined;
                if (!s.src || s.muted || (!segment && !s.playing)) return timeline.together([]);
                const speed = timeline.args.speed ?? s.speed ?? 1;
                const loop = segment ? timeline.args.loop === true : (s.loop ?? "none") !== "none";
                return timeline.sound(s.src, {
                    volume: timeline.args.volume ?? s.volume,
                    loop,
                    trimStart: segment ? timeline.args.from : s.trimStart,
                    trimEnd: segment ? (timeline.args.to ?? s.trimEnd) : s.trimEnd,
                    speed,
                    effects: s.audioEffects,
                    bus: s.bus,
                    optional: true,
                    closed: !loop,
                });
            },
        },
    },
    load: (loader, state) => {
        if (!state.src) return;
        loader.fill(resolveFill({
            type: "video", src: state.src, preset: gradeOf(state.filters, state.preset), trimStart: state.trimStart, trimEnd: state.trimEnd,
        } as unknown as FillProp));
    },
    measure: (measurer, state, children) => Flow.measure(measurer, state, children, Paint.inset(state)),
    layout: (box, state, children) => Flow.layout(box, state, children, Paint.inset(state)),
    render: (ctx, state) => {
        const s = state as unknown as VideoState & Values<typeof Paint.state> & Values<typeof Corners.state>;
        const picture = pictureOf(internalsOf(ctx).host, s, ctx.time.elapsed);
        const outline = { width: ctx.size.width, height: ctx.size.height, cornerRadius: s.cornerRadius, cornerStyle: s.cornerStyle, start: s.start, end: s.end };
        Paint.draw(ctx, state, Corners.rect(ctx.size, state), {
            fill: [(picture ?? UNSET_MEDIA_FILL), ...state.fill] as never,
            // The overlay lies on the picture only, masked by it.
            overlay: () => (picture
                ? new Graphics2D().mask().rect(outline).fill([picture] as never).applyMask().rect(outline).fill(state.overlay).endMask()
                : null),
        });
    },
});

export type Video = NodeOf<typeof Video>;

// What code building a video names its props as, and the segments it plays.

export interface VideoProps extends RectProps {
    src?: string;
    /** How the (cropped) frame is scaled into the node's bounds. Default 'fill'. */
    fit?: ImageFit;
    /** Window onto the source frame, in fractions of its own size, applied before `fit`. */
    crop?: ImageCrop;
    /** Magnification on top of the fitted scale. `1` (default) is the fitted size. */
    zoom?: number;
    /** The point held fixed as `zoom` scales; also the alignment when it doesn't cover. */
    anchor?: Alignment;
    /** Raw frame→shape matrix; bypasses `crop`/`fit`/`zoom`/`anchor` and the bounds. */
    matrix?: ImageMatrix;
    /** Visual filters applied to the rendered frame (blur, color, posterizeTime, echo, …). */
    filters?: VideoAdjustment;
    /** The grade laid over the footage: an adjustment chain plus a 0–1 `intensity`, as a video fill's `preset` (see {@link VideoPresetProp}). Applied after `filters`, and `intensity` mixes the whole chain, `filters` included, against the ungraded frame. */
    preset?: VideoPresetProp;
    /** Whether playback advances with the node's clock (drives both picture and sound). Default true. */
    playing?: boolean;
    /** Explicit source time to show, in seconds. Omitted, the picture is timed from the moment this node appeared; set it to drive the playhead, or `null` to hand it back to the clock (`set()` merges a partial, so `undefined` won't clear it). */
    timestamp?: number | null;
    trimStart?: number;
    trimEnd?: number;
    /** Playback-rate multiplier for both picture and audio. Default 1. */
    speed?: number;
    loop?: 'forward' | 'reverse' | 'none';
    /** Length of one loop cycle, in seconds. Defaults to the trimmed clip length. */
    duration?: number;
    /** Audio volume in [0, 1]. Default 1. */
    volume?: number;
    /** Silence the video's audio track without affecting the picture. Default false. */
    muted?: boolean;
    /** Audio effects applied to the video's sound track (gain, eq, echo, …). */
    audioEffects?: AudioEffectsInput;
    /** The node id of an `AudioBus` in this clip to route the video's sound into. A `Video` is a `Node2D` so can't sit under a bus, its audio being welded to its picture; naming one (the same id a `SoundNode` under that bus writes as `parentId`) lets dialogue share a bus, so ducking the group is one edit. An id matching no bus routes to the master. */
    bus?: string;
    /**
     * An explicit **playback schedule**: stretches of this node's own clock during which the clip advances, and where in
     * the source each starts. Omitted, the clip runs from the moment the node appears, at `speed`. Given, `playing` and
     * `timestamp` are superseded: the picture takes its source time from the segment covering the current `elapsed`, and
     * sound is scheduled one clip per segment. It exists because a **pause** can't be expressed otherwise: `playing: false`
     * holds the first frame and the sound runs on the node's clock regardless, so a frozen picture would drift from it. A
     * schedule states that a paused stretch consumes no source, so they can't come apart. Still a pure function of the
     * clock: scrub, playthrough and export agree.
     */
    segments?: readonly VideoSegment[];

}

/** One stretch of a {@link Video}'s own clock during which its source advances (see {@link VideoProps.segments}). Trim and loop apply on top, so a schedule says when the clip runs and the clip's props say which part of the file it runs through. */
export interface VideoSegment {
    /** Second on the node's own clock (`NodeTime.elapsed`) this segment begins. */
    at: number;
    /** Source in-point for it, in seconds: where the picture reads from as the segment begins, whatever came before. */
    from: number;
    /** How long it runs, in seconds of the node's clock; `Infinity` for a clip left running (the open sentinel `AudioRequest.endAt` uses), resolved against the clip's length. */
    duration: number;
    /** Source out-point for it: the picture holds there and the sound stops. Defaults to the node's `trimEnd`; given, the node's `loop` no longer applies to this segment. */
    to?: number;
    /** Plays `from`�`to` over and over for the segment's length (a speed ramp restarting each pass). Needs a finite `to` or `trimEnd`. */
    loop?: boolean;
    /** Playback rate through it, or a ramp over source seconds after `from` (placed on `from`�`to`). Defaults to the node's own `speed`. */
    speed?: Param;
    /** Gain for its sound, or a ramp over the segment's own seconds. Defaults to the node's own `volume`. */
    volume?: Param;
}
