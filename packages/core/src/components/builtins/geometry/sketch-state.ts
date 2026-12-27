import type { StrokeProp, StrokeResolved } from "@/attributes/shape/stroke/stroke";
import { commandsFor } from "@/components/factory/commands-for";
import { Types } from "@/components/factory/types";
import {
    lerpSketchPens, resolveSketchPens, resolveSketchStrokes, type SketchPace, type SketchStroke, type SketchStrokeInput,
} from "@/components/builtins/geometry/sketch-ink";

const FRACTION = { min: 0, max: 1, step: 0.01, scale: 100, unit: "%" } as const;

/** What a drawing is and how much of it shows: the same entries on a flat sketch and on one in a 3D scene. */
export const state = {
    pens: Types.custom<Readonly<Record<string, StrokeProp>>, Record<string, StrokeResolved>>({}, {
        resolve: resolveSketchPens, lerp: lerpSketchPens,
    }),
    strokes: Types.custom<readonly SketchStrokeInput[], SketchStroke[]>([], { resolve: resolveSketchStrokes }),
    start: Types.number(0, FRACTION),
    end: Types.number(1, FRACTION),
    pace: Types.oneOf(["length", "recorded"] as const, { default: "length" }),
};

export const commands = commandsFor(state, {
    /** Reveals more or less of the drawing. A `pace` given takes hold from the command's first frame. */
    progressTo: {
        args: {
            start: Types.custom<number | undefined>(undefined),
            end: Types.custom<number | undefined>(undefined),
            pace: Types.custom<SketchPace | undefined>(undefined),
        },
        run: (timeline, state) => {
            const { start, end, pace } = timeline.args;
            return timeline.animate((t) => ({
                ...(start !== undefined ? { start: state.start + (start - state.start) * t } : {}),
                ...(end !== undefined ? { end: state.end + (end - state.end) * t } : {}),
                ...(pace === "length" || pace === "recorded" ? { pace } : {}),
            }));
        },
    },
});

/** The props of {@link state}. */
export interface SketchDrawingProps {
    /** The pens, by name: each a stroke (`weight`, `fill`, `cap`, `brush`, `profile`, …). */
    pens?: Readonly<Record<string, StrokeProp>>;
    /** The strokes in order: `{ pen, points }`, or `{ erase: true, weight, points }` to cut what was drawn before it. A point is `[x, y, pressure = 1, ms, tilt = 0]` in the node's unit box. */
    strokes?: readonly SketchStrokeInput[];
    /** Where the drawing starts to show, 0–1 of its ink. */
    start?: number;
    /** Where it stops, 0–1. */
    end?: number;
    /** What `start` and `end` count: ink `'length'` (default), or the `'recorded'` milliseconds of the points. */
    pace?: SketchPace;
}
