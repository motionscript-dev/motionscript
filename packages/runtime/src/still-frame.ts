import { frameSpecAtTime, type FrameSpec } from "@motionscript/core";

/** Which frame to draw: a global frame index, the timeline's `"first"`/`"last"`, or a `FrameSpec`. */
export type FrameRef = FrameSpec | number | "first" | "last";

/** Which frame a still request names: `time` (seconds, at `fps`) wins over `frame`, and neither is the first. */
export function stillFrameSpec(options: { frame?: FrameRef; time?: number } | undefined, fps: number): FrameSpec {
    if (options?.time !== undefined) return frameSpecAtTime(options.time, fps);
    const frame = options?.frame;
    if (frame === undefined || frame === "first") return { kind: "first" };
    if (frame === "last") return { kind: "last" };
    if (typeof frame === "number") return { kind: "frame", frame };
    return frame;
}
