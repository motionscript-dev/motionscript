/** Letter poses: a `Text` node's per-letter offsets, what counts as a letter or a word, and the list a renderer reads. */
import type { AttributeOps } from "@/attributes/shared/operators";
import { lerpNumber } from "@/tween/lerp";
import type { LetterPose, LetterRange, LetterUnit, PosedLetter, ResolvedLetterPose } from "./types";

/** A run of letters a staggered animation moves as one: `count` letters from letter `first`, over `[start, end)` of the string. */
export interface LetterGroup extends LetterRange {
    first: number;
    count: number;
}

export interface LetterOps {
    /** The pose that leaves a letter where layout set it. */
    readonly REST: ResolvedLetterPose;
    isRest(pose: ResolvedLetterPose | null | undefined): boolean;
    /** One loose pose stated in full. */
    pose(value: LetterPose | null | undefined): ResolvedLetterPose;
    /** The pose `t` of the way from `from` to `to`. */
    mix(from: ResolvedLetterPose, to: ResolvedLetterPose, t: number): ResolvedLetterPose;
    /** Every letter of `text`, in order: a base character with its marks, an emoji sequence, a flag. Spaces and newlines are letters too, so an index counts what a caret steps over. */
    letters(text: string): LetterRange[];
    /** What a staggered animation moves as one, in order, skipping whitespace: each letter, or each run of letters between whitespace. */
    groups(text: string, unit: LetterUnit): LetterGroup[];
    /** The letters of `text` that `poses` (indexed by letter) move off rest, with their offsets in the string. */
    posed(text: string, poses: readonly (ResolvedLetterPose | null)[]): PosedLetter[];
}

const REST: ResolvedLetterPose = Object.freeze({ x: 0, y: 0, scale: 1, scaleX: 1, scaleY: 1, rotation: 0, skewX: 0, skewY: 0, rotationX: 0, rotationY: 0, opacity: 1, blur: 0 });
/** Past this a skew's tangent runs away: a letter leaning flat is no letter. */
const SKEW_LIMIT = 85;

/**
 * A grapheme, near enough, and the same on every machine (no `Intl.Segmenter`, whose tables move with the ICU a
 * runtime ships): CRLF, a regional-indicator pair, or a base with its marks, skin-tone modifiers and ZWJ joins.
 */
const LETTER = /\r\n|\p{RI}{2}|[^\p{M}](?:\p{M}|\p{EMod}|‍[^\p{M}])*|\p{M}+/gsu;
const SPACE = /^\s+$/u;

function finite(value: unknown, fallback: number): number {
    return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

function pose(value: LetterPose | null | undefined): ResolvedLetterPose {
    if (value == null) return REST;
    return {
        x: finite(value.x, 0),
        y: finite(value.y, 0),
        scale: finite(value.scale, 1),
        scaleX: finite(value.scaleX, 1),
        scaleY: finite(value.scaleY, 1),
        rotation: finite(value.rotation, 0),
        skewX: clamp(finite(value.skewX, 0), -SKEW_LIMIT, SKEW_LIMIT),
        skewY: clamp(finite(value.skewY, 0), -SKEW_LIMIT, SKEW_LIMIT),
        rotationX: finite(value.rotationX, 0),
        rotationY: finite(value.rotationY, 0),
        opacity: clamp(finite(value.opacity, 1), 0, 1),
        blur: Math.max(0, finite(value.blur, 0)),
    };
}

function isRest(p: ResolvedLetterPose | null | undefined): boolean {
    return (
        p == null ||
        (p.x === 0 && p.y === 0 && p.scale === 1 && p.scaleX === 1 && p.scaleY === 1 && p.rotation === 0 && p.skewX === 0 &&
            p.skewY === 0 && p.rotationX === 0 && p.rotationY === 0 && p.opacity === 1 && p.blur === 0)
    );
}

function mix(p: ResolvedLetterPose, q: ResolvedLetterPose, t: number): ResolvedLetterPose {
    return {
        x: lerpNumber(p.x, q.x, t),
        y: lerpNumber(p.y, q.y, t),
        scale: lerpNumber(p.scale, q.scale, t),
        scaleX: lerpNumber(p.scaleX, q.scaleX, t),
        scaleY: lerpNumber(p.scaleY, q.scaleY, t),
        rotation: lerpNumber(p.rotation, q.rotation, t),
        skewX: lerpNumber(p.skewX, q.skewX, t),
        skewY: lerpNumber(p.skewY, q.skewY, t),
        rotationX: lerpNumber(p.rotationX, q.rotationX, t),
        rotationY: lerpNumber(p.rotationY, q.rotationY, t),
        opacity: lerpNumber(p.opacity, q.opacity, t),
        blur: lerpNumber(p.blur, q.blur, t),
    };
}

function letters(text: string): LetterRange[] {
    const out: LetterRange[] = [];
    for (const match of text.matchAll(LETTER)) out.push({ start: match.index, end: match.index + match[0].length });
    return out;
}

/**
 * The letter-poses attribute: a `Text` node's `letters`, one pose per letter (by {@link LetterOps.letters} index),
 * `null` or a missing entry at rest. Tweens letter by letter; a list shorter than the other is padded with rest.
 */
export const letterOps: AttributeOps<readonly (LetterPose | null)[], (ResolvedLetterPose | null)[]> & LetterOps = {
    REST,
    isRest,
    pose,
    mix,
    resolve(value) {
        if (!Array.isArray(value)) return [];
        return value.map((entry) => {
            const p = pose(entry);
            return isRest(p) ? null : p;
        });
    },
    lerp(from, to, t) {
        const n = Math.max(from.length, to.length);
        const out: (ResolvedLetterPose | null)[] = new Array(n);
        for (let i = 0; i < n; i++) {
            const a = from[i] ?? null;
            const b = to[i] ?? null;
            if (a === null && b === null) {
                out[i] = null;
                continue;
            }
            out[i] = mix(a ?? REST, b ?? REST, t);
        }
        return out;
    },
    letters,
    groups(text, unit) {
        const all = letters(text);
        const out: LetterGroup[] = [];
        let open: LetterGroup | null = null;
        all.forEach((range, i) => {
            if (SPACE.test(text.slice(range.start, range.end))) {
                open = null;
                return;
            }
            if (unit === "words" && open) {
                open.end = range.end;
                open.count++;
                return;
            }
            open = { start: range.start, end: range.end, first: i, count: 1 };
            out.push(open);
        });
        return out;
    },
    posed(text, poses) {
        if (poses.length === 0) return [];
        const out: PosedLetter[] = [];
        const all = letters(text);
        for (let i = 0; i < Math.min(all.length, poses.length); i++) {
            const p = poses[i];
            if (p && !isRest(p)) out.push({ ...all[i], ...p });
        }
        return out;
    },
};
