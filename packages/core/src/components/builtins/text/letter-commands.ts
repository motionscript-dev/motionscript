/** `Text`'s letter commands: a staggered cascade in or out, and posing chosen letters. */
import { letterOps } from "@/attributes/text/letters";
import { textOps } from "@/attributes/text/ops";
import type { LetterPose, LetterRange, LetterUnit, ResolvedLetterPose, TextCase } from "@/attributes/text/types";
import type { Timeline, Piece } from "@/components/factory/api";
import { Types } from "@/components/factory/types";
import { STAGGER_ORDERS, staggerProgress, staggerRanks, staggerSchedule, type StaggerOrder } from "@/components/modules/stagger";
import { easeOut } from "@/tween/ease/constants";

interface LetterState {
    readonly text: string;
    readonly textCase: TextCase;
    readonly letters: (ResolvedLetterPose | null)[];
}

interface PoseArgs {
    readonly x: number;
    readonly y: number;
    readonly scale: number;
    readonly rotation: number;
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

/** The six pose fields as command args: offsets and blur in ems, shown as % of the type size. */
function poseArgs(p: LetterPose) {
    const full = letterOps.pose(p);
    return {
        x: fraction(full.x),
        y: fraction(full.y),
        scale: fraction(full.scale, 0),
        rotation: Types.number(full.rotation, { unit: "°" }),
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
    /** The letters `ranges` cover (offsets into the text, as `runs` give them) tween to the args' pose together. */
    animateLetters: {
        args: {
            ranges: Types.custom<LetterRange[]>([], { kind: "textRanges" }),
            ...poseArgs({}),
        },
        run: (timeline: Timeline<PoseArgs & { readonly ranges: LetterRange[] }, { letters: (LetterPose | null)[] }>, state: LetterState) => {
            const text = textOps.applyCase(state.text, state.textCase);
            const ranges = Array.isArray(timeline.args.ranges) ? timeline.args.ranges : [];
            const to = letterOps.pose(timeline.args);
            const letters = letterOps.letters(text).map((range, i) => (picked(range, ranges) ? to : state.letters[i] ?? null));
            return timeline.tween({ letters });
        },
    },
};
