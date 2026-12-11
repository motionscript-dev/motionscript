import type { ServerTimeline } from '@motionscript/server';

export interface DocNode {
    id?: string;
    type?: string;
    parentId?: string | null;
    props?: Record<string, unknown>;
    startAt?: number;
    endAt?: number | null;
}

export interface DocCommand {
    id?: string;
    type?: string;
    targetId?: string | null;
    at?: number;
    duration?: number;
    loop?: { count?: number | null };
    args?: Record<string, unknown>;
}

/** A track's clip where it sits on the timeline, in frames (`end` excluded). */
export interface TimedClip {
    id: string;
    kind: string;
    /** `tracks[2].clip`, or `` for a lone clip: where its nodes' issue paths start. */
    at: string;
    start: number;
    end: number;
    nodes: DocNode[];
    commands: DocCommand[];
}

/** The document's clips beside the timeline's tracks; a code project's entry has none to read, so its clips are empty. */
export function timedClips(document: unknown, timeline: ServerTimeline): TimedClip[] {
    const doc = document as { kind?: string; tracks?: Array<{ clip?: unknown }> } | undefined;
    const sources = doc?.kind === 'project'
        ? (doc.tracks ?? []).map((t, i) => ({ clip: t.clip, at: `tracks[${i}].clip` }))
        : [{ clip: doc, at: '' }];
    return timeline.tracks.map((track, i) => {
        const clip = sources[i]?.clip as { nodes?: unknown; commands?: unknown } | undefined;
        return {
            ...track,
            at: sources[i]?.at ?? '',
            nodes: Array.isArray(clip?.nodes) ? clip.nodes as DocNode[] : [],
            commands: Array.isArray(clip?.commands) ? clip.commands as DocCommand[] : [],
        };
    });
}

export function issuePath(clip: TimedClip, rest: string): string {
    return clip.at ? `${clip.at}.${rest}` : rest;
}

/** The frame each command has finished on: where a scene is meant to be looked at. */
export function settleFrames(clip: TimedClip, fps: number): Array<{ frame: number; command: number }> {
    return clip.commands.map((command, i) => {
        const passes = command.loop && typeof command.loop.count === 'number' ? Math.floor(command.loop.count) + 1 : 1;
        const seconds = (command.at ?? 0) + (command.duration ?? 0) * passes;
        const frame = clip.start + Math.round(seconds * fps);
        return { frame: Math.max(clip.start, Math.min(frame, clip.end - 1)), command: i };
    });
}

/** The topmost picture track playing at `frame`. */
export function clipAt(clips: readonly TimedClip[], frame: number): TimedClip | undefined {
    for (let i = clips.length - 1; i >= 0; i--) {
        const clip = clips[i];
        if (clip.kind !== 'audio' && frame >= clip.start && frame < clip.end) return clip;
    }
    return undefined;
}

export function secondsLabel(frame: number, fps: number): string {
    return `${(frame / fps).toFixed(2)}s`;
}
