/** The text attribute's types. A `TextRun` is what an author writes and a `ResolvedTextRun` what a renderer reads; a `TextStyle` is the partial style every source of text defaults speaks (`<DefaultTextStyle>`, a `variant` preset, `theme.typography`). */
import type { Fill } from "@/attributes/shape/fill/chain";
import type { FillResolved } from "@/attributes/shape/fill/union";
import type { Stroke, StrokeResolved } from "@/attributes/shape/stroke/stroke";
import type { Shadow, ShadowResolved } from "@/attributes/shape/shadow/shadow";

export type TextAlign = 'left' | 'right' | 'center' | 'justify' | 'start' | 'end';

/** Where a block shorter (or taller) than its box sits in it. */
export type VerticalAlign = 'top' | 'center' | 'bottom';

export type TextDecoration = 'none' | 'underline' | 'line-through';

/** `'title'` capitalises the first letter of each word and leaves the rest as typed. */
export type TextCase = 'none' | 'upper' | 'lower' | 'title';

export type FontStyle = 'normal' | 'italic' | 'oblique';

/** A stretch of a `Text` node's string set apart from the rest: `[start, end)` offsets, an absent field being the node's own. */
export interface TextRun {
    start: number;
    end: number;
    fontFamily?: string;
    fontSize?: number;
    fontWeight?: number;
    fontStyle?: FontStyle;
    letterSpacing?: number;
    textDecoration?: TextDecoration;
    fill?: Fill;
    stroke?: Stroke;
    shadow?: Shadow;
}

/** A {@link TextRun} with its paints resolved. */
export interface ResolvedTextRun extends Omit<TextRun, "fill" | "stroke" | "shadow"> {
    fill?: FillResolved[];
    stroke?: StrokeResolved[];
    shadow?: ShadowResolved[];
}

/** A text node's style vocabulary: each field is the loose author-facing type of the matching `Text` prop, optional so a descendant inherits exactly the keys a source sets. */
export interface TextStyle {
    fontFamily?: string;
    fontSize?: number | 'autofit';
    fontWeight?: number;
    fontStyle?: FontStyle;
    letterSpacing?: number;
    lineHeight?: number;
    textAlign?: TextAlign;
    fill?: Fill;
    stroke?: Stroke;
    shadow?: Shadow;
}

/** A {@link TextStyle} key that shapes text rather than paints it. */
export type TextShapingKey = Exclude<keyof TextStyle, "fill" | "stroke" | "shadow">;

/**
 * One letter's pose, away from where layout set it: `x`, `y` and `blur` in ems (fractions of the letter's type
 * size, so a pose reads the same at any size), `y` up; `rotation` clockwise and `skewX`/`skewY` in degrees, about
 * the letter's centre like `scale` and its stretch `scaleX`/`scaleY` (a positive `skewX` leans the letter's top
 * right, a positive `skewY` lifts its right side). `rotationX`/`rotationY` tilt it in depth, in degrees, as a node's
own do, seen in perspective from five ems away. None of them moves another letter. A field left out sits at rest.
 */
export interface LetterPose {
    x?: number;
    y?: number;
    scale?: number;
    scaleX?: number;
    scaleY?: number;
    rotation?: number;
    skewX?: number;
    skewY?: number;
    rotationX?: number;
    rotationY?: number;
    opacity?: number;
    blur?: number;
}

/** A {@link LetterPose} with every field stated. */
export type ResolvedLetterPose = Required<LetterPose>;

/** A run of the string a pose moves, `[start, end)` offsets as {@link TextRun}'s: one letter, or a word in the `"words"` units. */
export interface LetterRange {
    start: number;
    end: number;
}

/** What a renderer reads: a letter's offsets in the string and its pose, as {@link LetterPose} measures it. Only letters off rest are listed. */
export interface PosedLetter extends LetterRange, ResolvedLetterPose {}

/** What a staggered text animation moves as one: each letter, or each word. */
export type LetterUnit = "letters" | "words";
