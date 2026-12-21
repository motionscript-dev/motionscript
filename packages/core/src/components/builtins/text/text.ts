import { fillOps } from "@/attributes/shape/fill/registry";
import { strokeOps } from "@/attributes/shape/stroke/stroke";
import { shadowOps } from "@/attributes/shape/shadow/shadow";
import { letterOps } from "@/attributes/text/letters";
import { textOps } from "@/attributes/text/ops";
import type { LetterPose, ResolvedLetterPose, ResolvedTextRun, TextRun, FontStyle, TextAlign, TextCase, TextDecoration, VerticalAlign } from "@/attributes/text/types";
import { formatNumber } from "@/components/builtins/text/number-format";
import { numberNodePattern } from "@/components/builtins/text/number-pattern";
import { letterCommands } from "@/components/builtins/text/letter-commands";
import type { PathData } from "@/render/descriptors/path";
import { PathBuilder } from "@/render/descriptors/path-builder";
import type { NodeOf } from "@/components/factory/api";
import { component2d } from "@/components/factory/component2d";
import { Types } from "@/components/factory/types";
import * as Paint from "@/components/modules/paint";
import * as TextLayout from "@/components/modules/text-layout";
import * as TextStyle from "@/components/modules/text-style";

import type { Node2DProps } from "@/components/trees/2d/node2d";
import type { Fill } from "@/attributes/shape/fill/chain";
import type { Stroke } from "@/attributes/shape/stroke/stroke";
import type { PaintProps } from "@/components/builtins/geometry/geometry";
import type { Shadow } from "@/attributes/shape/shadow/shadow";

/**
 * The text built-ins. A glyph node paints like a shape, but has no outline to
 * lay an overlay over, so it takes Paint without one; its face comes from
 * TextStyle, which inherits what the author left unset.
 */

const { overlay: _overlay, ...glyphPaint } = Paint.state;
const { overlayTo: _overlayTo, ...glyphCommands } = Paint.commands;

/** Glyphs hug themselves; `'autofit'` fills the box it fits to. */
const autofits = (state: { readonly fontSize: number | "autofit" }) => (state.fontSize === "autofit" ? "fill" : "hug");

const NO_RUNS: readonly never[] = [];

function resolvePath(value: PathData | PathBuilder | null | undefined): PathData | null {
    if (value == null) return null;
    return value instanceof PathBuilder ? value.toCommands() : value;
}

function resolveRuns(value: TextRun[] | null | undefined): ResolvedTextRun[] {
    if (!Array.isArray(value)) return [];
    return value.map(({ fill, stroke, shadow, ...run }) => ({
        ...run,
        ...(fill === undefined ? {} : { fill: fillOps.resolve(fill) }),
        ...(stroke === undefined ? {} : { stroke: strokeOps.resolve(stroke) }),
        ...(shadow === undefined ? {} : { shadow: shadowOps.resolve(shadow) }),
    }));
}

/** The letters of `text` (as cased) inside `[start, end)` faded to `k` over their own poses. */
function fadedLetters(text: string, poses: readonly (ResolvedLetterPose | null)[], start: number, end: number, k: number): (ResolvedLetterPose | null)[] {
    return letterOps.letters(text).map((r, i) => {
        const own = poses[i] ?? null;
        if (r.start < start || r.end > end) return own;
        const p = own ?? letterOps.REST;
        return { ...p, opacity: p.opacity * k };
    });
}

/** `change`'s fade: the part that differs fades out over the first half, the text swaps, the new part fades in. */
function fadeChange(state: { readonly text: string; readonly textCase: TextCase; readonly letters: (ResolvedLetterPose | null)[] }, next: string) {
    const from = textOps.applyCase(state.text, state.textCase);
    const to = textOps.applyCase(next, state.textCase);
    let head = 0;
    while (head < from.length && head < to.length && from[head] === to[head]) head++;
    let tail = 0;
    while (tail < from.length - head && tail < to.length - head && from[from.length - 1 - tail] === to[to.length - 1 - tail]) tail++;
    const was = state.letters;
    return (t: number) => {
        if (t >= 1) return { text: next, letters: was };
        if (t < 0.5) return { text: state.text, letters: fadedLetters(from, was, head, from.length - tail, 1 - 2 * t) };
        return { text: next, letters: fadedLetters(to, was, head, to.length - tail, 2 * t - 1) };
    };
}

const textState = {
    ...glyphPaint,
    ...TextStyle.state,
    text: Types.text("", { typing: true }),
    wrap: false,
    path: Types.custom<PathData | PathBuilder | null, PathData | null>(null, { resolve: resolvePath }),
    runs: Types.custom<TextRun[], ResolvedTextRun[]>([], { resolve: resolveRuns, animatable: false }),
    letters: Types.custom<(LetterPose | null)[], (ResolvedLetterPose | null)[]>([], { resolve: letterOps.resolve, lerp: letterOps.lerp }),
};

interface TextSourceState {
    readonly text: string;
    readonly wrap: boolean;
    readonly path: PathData | null;
    readonly runs: ResolvedTextRun[];
    readonly letters: (ResolvedLetterPose | null)[];
}

const textSource = (state: TextSourceState) =>
    ({ text: state.text, wraps: state.wrap, glyphPath: state.path, runs: state.runs, letters: state.letters });

/** Copy somebody typed: wraps when asked, rides a path, styles stretches of itself. */
export const Text = component2d({
    key: "text",
    allowedChildren: [],
    state: textState,
    defaults: {
        width: (state) => (state.fontSize === "autofit" || state.wrap ? "fill" : "hug"),
        height: autofits,
    },
    commands: {
        ...glyphCommands,
        /**
         * The text becomes `text`; what the two share at the start and end stays. `retype` backspaces the rest
         * and types the new part; `fade` fades the old part out, then the new part in.
         */
        change: {
            args: { text: Types.text("", { multiline: true }), mode: Types.oneOf(["retype", "fade"] as const) },
            run: (timeline, state) => {
                if (timeline.args.mode !== "fade") return timeline.tween({ text: timeline.args.text });
                return timeline.animate(fadeChange(state, timeline.args.text));
            },
        },
        append: {
            args: { text: Types.text("", { multiline: true }) },
            run: (timeline, state) => timeline.tween({ text: state.text + timeline.args.text }),
        },
        prepend: {
            args: { text: Types.text("", { multiline: true }) },
            run: (timeline, state) => timeline.tween({ text: timeline.args.text + state.text }),
        },
        ...letterCommands,
    },
    load: (loader, state) => TextLayout.load(loader, state, textSource(state)),
    measure: (measurer, state) => TextLayout.measure(measurer, state, textSource(state)),
    render: (ctx, state) => TextLayout.draw(ctx, state, textSource(state)),
});

const numberState = {
    ...glyphPaint,
    ...TextStyle.state,
    value: 0,
    format: Types.custom<NumberFormat>("number"),
    customPattern: "",
    fractionDigits: 0,
    grouped: true,
    currencySymbol: "$",
};

const numberSource = (state: Parameters<typeof numberNodePattern>[0] & { readonly value: number }) =>
    ({ text: formatNumber(state.value, numberNodePattern(state)), wraps: false, glyphPath: null, runs: NO_RUNS, letters: NO_RUNS });

/** A figure, formatted from its value: a quantity, not copy. */
export const NumberNode = component2d({
    key: "number",
    allowedChildren: [],
    state: numberState,
    defaults: { width: autofits, height: autofits },
    commands: { ...glyphCommands, countTo: { args: ["value"] } },
    load: (loader, state) => TextLayout.load(loader, state, numberSource(state)),
    measure: (measurer, state) => TextLayout.measure(measurer, state, numberSource(state)),
    render: (ctx, state) => TextLayout.draw(ctx, state, numberSource(state)),
});

/** The face text below it is set in, field by field, over whatever is inherited from above. */
export const DefaultTextStyle = component2d({
    key: "default-text-style",
    state: TextStyle.provided,
    provide: (state, inherited) => TextStyle.provide(state, inherited),
    render: (ctx, state) => ctx.textStyle(TextStyle.current(state), () => ctx.children()),
});

export type Text = NodeOf<typeof Text>;
export type NumberNode = NodeOf<typeof NumberNode>;
export type DefaultTextStyle = NodeOf<typeof DefaultTextStyle>;

// What code building a text node names its props as.

/** The fields a string is shaped and set by, shared by every node that draws glyphs. */
export interface TextBaseProps extends PaintProps {
    fontSize: number | 'autofit';
    fontFamily: string;
    fontWeight: number;
    fontStyle: FontStyle;
    letterSpacing: number;
    lineHeight: number;
    textAlign: TextAlign;
    verticalAlign: VerticalAlign;
    textDecoration: TextDecoration;
    textCase: TextCase;
    minFontSize: number;
    /** Name of a `theme.typography` preset (e.g. `"header"`) supplying any text-style prop not set explicitly. Precedence: explicit prop, then preset, then an inherited `<DefaultTextStyle>`. */
    variant: string;
}

export interface TextProps extends TextBaseProps {
    text: string;
    /** Wrap onto more lines once the text runs out of width. */
    wrap: boolean;
    /** Wraps the text around a path (text-on-path), taking the same shapes as {@link Path}'s `d` (SVG string, `PathCommand[]`, {@link PathBuilder}). Single line: `wrap`, `\n` and `runs` are ignored. */
    path: PathData | PathBuilder;
    /** Stretches of `text` styled apart from the node (see {@link TextRun}); the later of two overlapping runs wins, offsets past the end style nothing, ignored on a `path`. */
    runs: TextRun[];
    /** Each letter's pose away from where layout set it, by letter (see {@link LetterPose}); `null` or a missing entry sits at rest. Tweens letter by letter; shaping and layout ignore it. */
    letters: (LetterPose | null)[];
}

/** How a {@link NumberNode}'s value is written: `'custom'` hands {@link NumberProps.customPattern} over verbatim; the others compose a pattern from {@link NumberProps.fractionDigits} and {@link NumberProps.grouped}. */
export type NumberFormat = "currency" | "percent" | "number" | "custom";

export interface NumberProps extends TextBaseProps {
    /** The numeric value to display. Tweenable — `to({ value })` counts. */
    value: number;
    /** How the figure is written: `'number'` (default), `'currency'` (prefixed with {@link NumberProps.currencySymbol}), `'percent'` (x100 and `%`, so `0.42` is `42%`), `'custom'` ({@link NumberProps.customPattern}, verbatim). */
    format: NumberFormat;
    /** The pattern when {@link NumberProps.format} is `'custom'`, in the grammar `formatNumber` takes (`#,##0.00`, `0.0%`, `$#,##0`). */
    customPattern: string;
    /** Fixed decimal places, always exactly this many so a counting animation doesn't flicker trailing digits across an integer boundary. */
    fractionDigits: number;
    /** Group digits in threes — `1,000` rather than `1000`. */
    grouped: boolean;
    /** The symbol a `'currency'` figure is prefixed with. */
    currencySymbol: string;
}

export interface DefaultTextStyleProps extends Node2DProps {
    fontFamily: string;
    fontSize: number | 'autofit';
    fontWeight: number;
    fontStyle: FontStyle;
    letterSpacing: number;
    lineHeight: number;
    textAlign: TextAlign;
    fill: Fill;
    stroke: Stroke;
    shadow: Shadow;
}
