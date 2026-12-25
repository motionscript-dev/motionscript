import { namesIn } from "./check";
import { descend } from "./least-squares";
import type { Fact, Problem, Saying } from "./problem";
import { badness, badnessIn, begin, doubted, dropping, type Begun } from "./solve";
import { SOLVING, sumOf } from "./start";
import type { PhotoInput3D, PhotoRelation3D } from "./types";

/** Something said that the photos speak against, and what is left without it. */
export interface FalseSaying {
    input: PhotoInput3D;
    begun: Begun;
    said: readonly Saying[];
    /** What else could be the false one: leaving it out instead explains as much. */
    or: readonly Saying[];
    badness: number;
}

/** What it costs that something false holds by chance: a pair that is not mirrored, and yet as high and as far forward on both sides. */
const LUCK = 5;
/** Two accounts this near in badness are as good as each other. */
const AS_GOOD = 12;

/**
 * The one thing said (a relation, one name of its list, the turntable) without which everything else agrees. A false one
 * bends all places until it nearly holds, so it does not look broken itself and right marks do.
 */
export function falseSaying(input: PhotoInput3D, begun: Begun): FalseSaying | null {
    const { problem, fits, seeds } = begun, { said, marks } = problem;
    if (said.length === 0) return null;
    const without = (left: ReadonlySet<number>) => problem.facts.filter((fact) => fact.said === undefined || !left.has(fact.said));
    const from = (facts: readonly Fact[], starts: readonly Float64Array[], steps: number) => {
        const sum = sumOf(problem, facts, problem.free, SOLVING);
        const ends = starts.map((start) => { const p = start.slice(); return { p, cost: descend(sum, p, steps) }; }).sort((a, b) => a.cost - b.cost);
        return Number.isFinite(ends[0].cost) ? { p: ends[0].p, badness: badness(problem, facts, ends[0].p) } : null;
    };
    // A distance that alone says how large it is contradicts nothing. Without it all would shrink, and every error in units with it.
    const distances = said.flatMap((one, i) => (one !== "turntable" && "distance" in one.relation ? [i] : []));
    const size = problem.sized ? undefined : distances[0];
    const all = said.map((_, i) => i).filter((i) => i !== size || distances.length > 1), needed = dropping(marks.length), told = badness(problem, problem.facts, fits[0].p);
    const none = from(without(new Set(all.filter((i) => i !== size))), [fits[0].p, ...seeds], 30);
    if (!none || none.badness + needed > told) return null;

    const lists = [...new Set(said.map((one) => (one === "turntable" ? one : one.relation)))].map((relation) => all.filter((i) => { const one = said[i]; return one === relation || (one !== "turntable" && one.relation === relation); }));
    const tried = [...all.map((i) => [i]), ...lists.filter((list) => list.length > 1)].flatMap((list) => {
        const left = new Set(list), found = from(without(left), [fits[0].p, none.p], 15);
        // A whole list is false only where none of its names alone explains it, and a turntable says more than any list.
        return found ? [{ list, p: found.p, more: needed * (list.length > 1 || said[list[0]] === "turntable" ? 1.5 : 1), badness: found.badness }] : [];
    }).sort((a, b) => a.badness + a.more - b.badness - b.more).slice(0, 6).flatMap(({ list, p, more }) => {
        const found = from(without(new Set(list)), [p], 120);
        return found ? [{ list, badness: found.badness + more, luck: LUCK * heldAnyway(problem, new Set(list), found.p) }] : [];
    }).sort((a, b) => a.badness + a.luck - b.badness - b.luck);
    // Without the only distance errors shrink a little even where guesses or a rim hold the size, so it loses a tie.
    const asGood = (one: { badness: number }) => tried.filter((other) => other !== one && other.badness < one.badness + AS_GOOD);
    const best = tried[0] && distances.length === 1 && tried[0].list[0] === distances[0] ? asGood(tried[0])[0] ?? tried[0] : tried[0];
    if (!best || best.badness > told || badnessIn(problem, doubted(begun)) < best.badness) return null;
    const left = best.list.map((i) => said[i]), rest = withoutSaid(input, left), again = begin(rest);
    return again && {
        input: rest, begun: again, said: left, badness: best.badness,
        or: asGood(best).filter((other) => !other.list.some((i) => best.list.includes(i))).flatMap((other) => (other.list.length > 1 ? [] : [said[other.list[0]]])),
    };
}

/** How many of the numbers of what was left out come out as said without it. */
function heldAnyway({ facts }: Problem, left: ReadonlySet<number>, p: Float64Array): number {
    const out = new Float64Array(6);
    return facts.filter((fact) => left.has(fact.said ?? -1) && fact.relation !== undefined).reduce((sum, fact) => sum + (fact.write(p, out) ? out.subarray(0, fact.count).filter((off) => Math.abs(off) < 4).length : 0), 0);
}

function withoutSaid(input: PhotoInput3D, left: readonly Saying[]): PhotoInput3D {
    const relations = (input.relations ?? []).flatMap((relation): PhotoRelation3D[] => {
        const mine = left.filter((one) => one !== "turntable" && one.relation === relation) as Exclude<Saying, "turntable">[];
        if (mine.length === 0) return [relation];
        const names = namesIn(relation).filter((name) => !mine.some((one) => one.name === name)), key = listKey(relation);
        return mine.some((one) => one.name === undefined) || names.length < LEAST[key] ? [] : [{ ...relation, [key]: names }];
    });
    return { ...input, relations, ...(left.includes("turntable") && { turntable: false, sameLens: true }) };
}

const LEAST: Record<string, number> = { middle: 1, ground: 1, above: 2, level: 2, line: 3, plane: 4 };
const listKey = (relation: PhotoRelation3D) => Object.keys(LEAST).find((key) => key in relation) ?? "";

/** The relation with only the names it is false of. */
export function narrowed(said: readonly Saying[]): PhotoRelation3D | "turntable" {
    const [first] = said;
    if (first === "turntable") return first;
    const names = said.flatMap((one) => (one === "turntable" ? [] : one.name ?? []));
    const key = listKey(first.relation), all = namesIn(first.relation);
    if (names.length === 0 || key === "line" || key === "plane") return first.relation;
    return { ...first.relation, [key]: key === "above" || key === "level" ? [all[0], ...names] : names } as PhotoRelation3D;
}
