/** `Text`'s letter commands: a staggered cascade in or out, and posing chosen letters. */
import { fillOps } from "@/attributes/shape/fill/registry";
import type { FillResolved } from "@/attributes/shape/fill/union";
import { strokeOps, type StrokeResolved } from "@/attributes/shape/stroke/stroke";
import { shadowOps, type ShadowResolved } from "@/attributes/shape/shadow/shadow";
import { letterOps } from "@/attributes/text/letters";
import { mixRuns, type RunBase } from "@/attributes/text/runs";
import { textOps } from "@/attributes/text/ops";
import type { FontStyle, LetterPose, LetterRange, LetterUnit, ResolvedLetterPose, ResolvedTextRun, TextCase, TextDecoration, TextRun } from "@/attributes/text/types";
import type { Timeline, Piece } from "@/components/factory/api";
import { Types } from "@/components/factory/types";
import { STAGGER_ORDERS, staggerProgress, staggerRanks, staggerSchedule, type StaggerOrder } from "@/components/modules/stagger";
import { easeOut } from "@/tween/ease/constants";

interface LetterState {
    readonly text: string;
    readonly textCase: TextCase;
    readonly letters: (ResolvedLetterPose | null)[];
}

/** What a text node's own style reads as, under its runs. */
interface StyledState extends LetterState {
    readonly runs: ResolvedTextRun[];
    readonly fontFamily?: string;
    readonly fontSize: number | "autofit";
    readonly fontWeight?: number;
    readonly fontStyle?: FontStyle;
    readonly letterSpacing?: number;
    readonly textDecoration?: TextDecoration;
    readonly fill: FillResolved[];
    readonly stroke: StrokeResolved[];
    readonly shadow?: ShadowResolved[];
}

/** A run's style as an author writes it: any of a run's fields but its offsets. */
export type LetterStyle = Omit<TextRun, "start" | "end">;

/** The style as a run over each range, paints resolved; none when the style sets nothing. */
function styleRuns(style: LetterStyle | undefined, ranges: readonly LetterRange[]): ResolvedTextRun[] {
    if (style == null || typeof style !== "object") return [];
    const { fill, stroke, shadow, ...rest } = style;
    const fields = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined && v !== null && v !== ""));
    const paint = {
        ...(fill === undefined || fill === null ? {} : { fill: fillOps.resolve(fill) }),
        ...(stroke === undefined || stroke === null ? {} : { stroke: strokeOps.resolve(stroke) }),
        ...(shadow === undefined || shadow === null ? {} : { shadow: shadowOps.resolve(shadow) }),
    };
    if (Object.keys(fields).length === 0 && Object.keys(paint).length === 0) return [];
    return ranges.filter((r) => r.end > r.start).map((r) => ({ start: r.start, end: r.end, ...fields, ...paint }));
}

function runBase(s: StyledState): RunBase {
    return {
        fontFamily: s.fontFamily,
        fontSize: typeof s.fontSize === "number" ? s.fontSize : undefined,
        fontWeight: s.fontWeight,
        fontStyle: s.fontStyle,
        letterSpacing: s.letterSpacing,
        textDecoration: s.textDecoration,
        fill: s.fill,
        stroke: s.stroke,
        shadow: s.shadow ?? [],
    };
}

interface PoseArgs {
    readonly x: number;
    readonly y: number;
    readonly scale: number;
    readonly scaleX: number;
    readonly scaleY: number;
    readonly rotation: number;
    readonly skewX: number;
    readonly skewY: number;
    readonly rotationX: number;
    readonly rotationY: number;
    readonly opacity: number;
    readonly blur: number;
}

interface StaggerArgs extends PoseArgs {
    readonly by: LetterUnit;
    readonly order: StaggerOrder;
    readonly seed: number;
    readonly spread: number;
}

const fraction = (initial: number, min?: number, max?: number) => Types.number(initial, { unit: "%", scale: 100, min, max });

/** The pose fields as command args: offsets and blur in ems, shown as % of the type size. */
function poseArgs(p: LetterPose) {
    const full = letterOps.pose(p);
    return {
        x: fraction(full.x),
        y: fraction(full.y),
        scale: fraction(full.scale, 0),
        scaleX: fraction(full.scaleX, 0),
        scaleY: fraction(full.scaleY, 0),
        rotation: Types.number(full.rotation, { unit: "°" }),
        skewX: Types.number(full.skewX, { unit: "°", min: -85, max: 85 }),
        skewY: Types.number(full.skewY, { unit: "°", min: -85, max: 85 }),
        rotationX: Types.number(full.rotationX, { unit: "°" }),
        rotationY: Types.number(full.rotationY, { unit: "°" }),
        opacity: fraction(full.opacity, 0, 1),
        blur: fraction(full.blur, 0),
    };
}

function staggerArgs(pose: LetterPose) {
    return {
        by: Types.oneOf(["letters", "words"] as const),
        order: Types.oneOf(STAGGER_ORDERS),
        seed: Types.seed(1),
        spread: fraction(0.3, 0, 1),
        ...poseArgs(pose),
    };
}

/** Each letter from (`entering`) or to the args' pose, a group at a time on the stagger schedule, every group eased on its own. */
function cascade(timeline: Timeline<StaggerArgs, never>, state: LetterState, entering: boolean): Piece {
    const { by, order, seed, spread } = timeline.args;
    const text = textOps.applyCase(state.text, state.textCase);
    const count = letterOps.letters(text).length;
    const groups = letterOps.groups(text, by === "words" ? "words" : "letters");
    const windows = staggerSchedule(staggerRanks(groups.length, order, seed), spread);
    const away = letterOps.pose(timeline.args);
    const here = Array.from({ length: count }, (_, i) => state.letters[i] ?? null);
    return (timeline as Timeline<StaggerArgs, { letters: (LetterPose | null)[] }>).animate((t) => {
        const letters = here.slice();
        groups.forEach((group, k) => {
            const e = timeline.ease(staggerProgress(windows[k], t));
            for (let i = group.first; i < group.first + group.count; i++) {
                const rest = here[i] ?? letterOps.REST;
                letters[i] = entering ? letterOps.mix(away, rest, e) : letterOps.mix(rest, away, e);
            }
        });
        return { letters };
    }, { eased: false });
}

/** Whether letter `range` of the string falls in any of `ranges`. */
const picked = (range: LetterRange, ranges: readonly LetterRange[]) => ranges.some((r) => range.start < r.end && range.end > r.start);

export const letterCommands = {
    /** Letters arrive one after another from the pose the args give, each settling where layout set it. */
    staggerIn: {
        args: staggerArgs({ y: -0.45, opacity: 0, blur: 0.2 }),
        entrance: true,
        easing: easeOut(),
        run: (timeline: Timeline<StaggerArgs, never>, state: LetterState) => cascade(timeline, state, true),
    },
    /** Letters leave one after another for the pose the args give. */
    staggerOut: {
        args: staggerArgs({ y: 0.45, opacity: 0, blur: 0.2 }),
        easing: easeOut(),
        run: (timeline: Timeline<StaggerArgs, never>, state: LetterState) => cascade(timeline, state, false),
    },
    /**
     * The letters `ranges` cover (offsets into the text, as `runs` give them) tween to the args' pose together,
     * and into `style` as one more run over each range: a style changes the text itself (a size or a weight sets
     * the line again), a pose only moves the letters.
     */
    animateLetters: {
        args: {
            ranges: Types.custom<LetterRange[]>([], { kind: "textRanges" }),
            ...poseArgs({}),
            style: Types.custom<LetterStyle>({}, { kind: "textRun" }),
        },
        run: (
            timeline: Timeline<PoseArgs & { readonly ranges: LetterRange[]; readonly style: LetterStyle }, { letters: (LetterPose | null)[]; runs: ResolvedTextRun[] }>,
            state: StyledState,
        ) => {
            const text = textOps.applyCase(state.text, state.textCase);
            const ranges = Array.isArray(timeline.args.ranges) ? timeline.args.ranges : [];
            const to = letterOps.pose(timeline.args);
            const letters = letterOps.letters(text).map((range, i) => (picked(range, ranges) ? to : state.letters[i] ?? null));
            const added = styleRuns(timeline.args.style, ranges);
            if (added.length === 0) return timeline.tween({ letters });
            const from = state.runs ?? [];
            const runs = [...from, ...added];
            const base = runBase(state);
            const was = state.letters;
            return timeline.animate((t) => ({ letters: letterOps.lerp(was, letters, t), runs: mixRuns(from, runs, base, t) }));
        },
    },
};
