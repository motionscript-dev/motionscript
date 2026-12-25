import { costOf, descend, hatOf, leverageOf, spreadAt, type Spread, type Sum } from "./least-squares";
import { axesOf, eyeAt, FIRM, GUESSES, markFact, MARKS, problemOf, type Fact, type Mark, type Problem } from "./problem";
import { apart, beginnings, distinct, LOOKING, SOLVING, sumOf, trimmedPoses, type Fit, type TrimmedPose } from "./start";
import type { PhotoInput3D } from "./types";
import { DEG, elevationOf } from "./view";

export interface Solved {
    problem: Problem;
    p: Float64Array;
    /** Every fact the answer was made from. */
    sum: Sum;
    spread: Spread | null;
    /** As they were used: those of an exchanged pair have each other's pixels. */
    marks: readonly Mark[];
    /** Marks left out, by their place in `problem.marks`. */
    wrong: ReadonlySet<number>;
    /** Marks exchanged back, by their places. */
    swapped: readonly (readonly [number, number])[];
    /** The error of a mark (one deviation, long sides), and of a guess against what was said of it, as the photos show them. */
    scales: { mark: number; guess: number };
    other: Fit | null;
}

/** How many marks' worth of trust the expected errors start with, against what the photos themselves show. */
const PRIOR = [8, 4];
/** What leaving out one of so many marks has to win, about one false alarm in a hundred, and what exchanging two has to. */
export const dropping = (marks: number) => 14 + 3 * Math.log(marks);
/** Beside one wrong mark a right one looks a little wrong too, so a second has to win far more. */
const droppingAll = (wrong: number, marks: number) => dropping(marks) * (wrong < 2 ? wrong : 2 * wrong - 1);
export const SWAP = 13;

/** A problem, and the answers it may have, best first. */
export interface Begun {
    problem: Problem;
    fits: readonly Fit[];
    /** Of points nobody placed: how the photos lie by their marks alone, whatever else is said. */
    seeds: readonly Float64Array[];
}

export function begin(input: PhotoInput3D): Begun | null {
    const problem = problemOf(input), { fits, seeds } = beginnings(problem);
    return fits.length === 0 ? null : { problem, fits, seeds };
}

/** `doubting` off takes every mark at its word. */
export function solve(input: PhotoInput3D, doubting = true): Solved | null {
    const begun = begin(input);
    return begun && finish(begun, doubting ? doubted(begun) : told(begun));
}

const told = ({ problem, fits }: Pick<Begun, "problem" | "fits">): Story => ({ p: fits[0].p.slice(), marks: problem.marks, wrong: new Set(), swapped: [] });

export function finish({ problem, fits }: Begun, story: Story): Solved {
    const facts = factsWith(problem, story);
    let weights: readonly number[] = SOLVING;
    let sum = sumOf(problem, facts, problem.free, weights);
    let spread: Spread | null = null;
    for (let round = 0; round < 4; round++) {
        descend(sum, story.p, 15);
        spread = spreadAt(sum, story.p);
        if (!spread) break;
        weights = weighed(sum, story.p, spread);
        sum = sumOf(problem, facts, problem.free, weights);
    }
    descend(sum, story.p, 25);
    spread = spreadAt(sum, story.p);

    const cost = costOf(sum, story.p);
    const others = story.wrong.size + story.swapped.length > 0 ? [] : fits.slice(1).map(({ p }) => {
        const q = p.slice();
        return { p: q, cost: descend(sum, q, 25) };
    });
    const other = distinct(problem, others, 6).find((fit) => fit.cost < cost + 6 && apart(problem, fit.p, story.p) > 10 * DEG) ?? null;
    return { problem, p: story.p, sum, spread, marks: story.marks, wrong: story.wrong, swapped: story.swapped, scales: { mark: 1 / weights[MARKS], guess: 1 / weights[GUESSES] }, other };
}

/** One account of the marks: which are wrong, which are exchanged. */
export interface Story {
    p: Float64Array;
    marks: readonly Mark[];
    wrong: ReadonlySet<number>;
    swapped: readonly (readonly [number, number])[];
}

function factsWith({ facts, cameras, lenses, points, photos }: Problem, { marks, wrong }: Pick<Story, "marks" | "wrong">): Fact[] {
    return [
        ...facts.filter((fact) => fact.about !== "mark"),
        ...marks.flatMap((mark, i) => (wrong.has(i) ? [] : [markFact(mark, cameras[mark.photo], lenses[mark.photo], points[mark.point], photos[mark.photo])])),
    ];
}

/** Minus twice the log likelihood with the scale of each kind of error left open (Student's t), so guesses that are all worse than said don't make each mark look wrong. `used` is how many numbers of each kind went into the unknowns. */
function badnessOf(problem: Problem, facts: readonly Fact[], p: Float64Array, used: readonly number[]): number {
    const squares = [0, 0, 0], counts = [0, 0, 0];
    for (const group of [MARKS, GUESSES, FIRM]) {
        const terms = facts.filter((fact) => fact.group === group);
        squares[group] = costOf({ terms, weights: SOLVING }, p);
        counts[group] = terms.reduce((sum, term) => sum + term.count, 0);
    }
    return squares[FIRM] + PRIOR.reduce((sum, prior, i) => sum + (prior + Math.max(0, counts[i] - used[i])) * Math.log1p(squares[i] / prior), 0);
}

function usedBy(sum: Sum, p: Float64Array, spread: Spread | null): number[] {
    return [MARKS, GUESSES].map((group) => (spread ? sum.terms.reduce((total, term) => total + (term.group === group ? leverageOf(sum, p, term, spread) : 0), 0) : 0));
}

/** How bad an answer is with only what it can show for it, its leverage taken into account: to compare answers that take different things for true. */
export function badness(problem: Problem, facts: readonly Fact[], p: Float64Array): number {
    const sum = sumOf(problem, facts, problem.free, SOLVING);
    return badnessOf(problem, facts, p, usedBy(sum, p, spreadAt(sum, p)));
}

/** {@link badness} of a story, what it explained away counted. */
export function badnessIn(problem: Problem, story: Story): number {
    return badness(problem, factsWith(problem, story), story.p) + droppingAll(story.wrong.size, story.marks.length) + story.swapped.length * SWAP;
}

const STORIES = new WeakMap<Begun, Story>();

/** Leaves out or exchanges back marks the others speak against, one after another, at most two. */
export function doubted(begun: Begun): Story {
    const story = STORIES.get(begun) ?? doubt(begun);
    STORIES.set(begun, story);
    return story;
}

/** Whether one or two marks that are wrong are all there is to explain. */
export function explainsAll(problem: Problem, story: Story, most = 2): boolean {
    const many = story.wrong.size + story.swapped.length;
    return many <= most && many > 0 && costOf(sumOf(problem, factsWith(problem, story), problem.free, SOLVING), story.p) < GOOD * (story.marks.length - story.wrong.size);
}

/** What a mark costs on average in a fit with nothing left to explain. */
const GOOD = 1.6;

function doubt({ problem, fits, seeds }: Begun): Story {
    let story = told({ problem, fits });
    for (let round = 0; round < 2; round++) {
        const sum = sumOf(problem, factsWith(problem, story), problem.free, SOLVING);
        if (costOf(sum, story.p) < GOOD * (story.marks.length - story.wrong.size)) break;
        const spread = spreadAt(sum, story.p), used = usedBy(sum, story.p, spread);
        let best: Story | null = null, least = badnessOf(problem, sum.terms as readonly Fact[], story.p, used);
        // A wrong mark can have led to the wrong view as well.
        const usual = [story.p, ...fits.slice(1, 3).map((fit) => fit.p)];
        const without = round === 0 ? pointsWithout(problem, [...usual, ...seeds]) : [];
        const trimmed = round === 0 && without.length === 0 ? trimmedIn(problem, [...usual, ...seeds]) : [];
        for (const { change, needed, starts } of suspicions(problem, story, sum, spread, trimmed, without)) {
            const facts = factsWith(problem, change);
            for (const from of starts ?? usual) {
                const p = from.slice();
                if (!Number.isFinite(descend(sumOf(problem, facts, problem.free, SOLVING), p, 12))) continue;
                const badness = badnessOf(problem, facts, p, used) + needed;
                if (badness < least) { least = badness; best = { ...change, p }; }
            }
        }
        if (!best) break;
        story = best;
    }
    return story.wrong.size > 1 ? cleared(problem, story) : story;
}

/** How everything lies from one of `starts` with only the marks that `kept` takes, if those agree. */
function agreed(problem: Problem, starts: readonly Float64Array[], kept: (mark: Mark) => boolean): Fit | null {
    const rest = problem.facts.filter((fact) => fact.about !== "mark" || kept({ photo: fact.photo, point: fact.points[0] } as Mark));
    const looking = sumOf(problem, rest, problem.free, LOOKING), sum = sumOf(problem, rest, problem.free, SOLVING);
    for (const start of starts) {
        const p = start.slice();
        descend(looking, p, 8);
        const cost = descend(sum, p, 25);
        if (cost < GOOD * problem.marks.filter(kept).length) return { p, cost };
    }
    return null;
}

/** The points without which all the rest agrees, and how it then lies: a mark far off bends the view it would have to be seen from. */
function pointsWithout(problem: Problem, starts: readonly Float64Array[]): { point: number; p: Float64Array }[] {
    const { photos, points, marks } = problem;
    if (photos.length === 1) return [];
    return points.flatMap((_, point) => {
        if (marks.filter((mark) => mark.point === point).length < 2) return [];
        const fit = agreed(problem, starts, (mark) => mark.point !== point);
        return fit ? [{ point, ...fit }] : [];
    }).sort((a, b) => a.cost - b.cost).slice(0, 2);
}

/** The two marks of a photo that all the others speak against, with that photo's view by the rest of its marks. */
function trimmedIn(problem: Problem, starts: readonly Float64Array[]): TrimmedPose[] {
    const { photos, points, marks, given, start } = problem;
    if (photos.length === 1) return trimmedPoses(problem, 0, start, given.map((axes) => axes.every(Boolean)));
    if (photos.length === 2) return [];
    return photos.flatMap((_, k) => {
        const fit = agreed(problem, starts, (mark) => mark.photo !== k);
        return fit ? trimmedPoses(problem, k, fit.p, points.map((_, point) => marks.filter((mark) => mark.point === point && mark.photo !== k).length > 1)).slice(0, 2) : [];
    });
}

/** Takes back what was left out before the mark really wrong was found. */
function cleared(problem: Problem, story: Story): Story {
    let kept = story, least = badnessIn(problem, story);
    for (const mark of story.wrong) {
        const wrong = new Set(story.wrong);
        wrong.delete(mark);
        const p = story.p.slice(), back = { ...story, wrong, p };
        if (!Number.isFinite(descend(sumOf(problem, factsWith(problem, back), problem.free, SOLVING), p, 12))) continue;
        const badness = badnessIn(problem, back);
        if (badness < least) { least = badness; kept = back; }
    }
    return kept;
}

interface Suspicion {
    change: Pick<Story, "marks" | "wrong" | "swapped">;
    needed: number;
    /** Where to solve it from, if not from the story so far. */
    starts?: readonly Float64Array[];
}

/** Each mark that may be wrong and each two that may be exchanged. Of several photos, only those a linear look finds worth solving for. */
function suspicions(problem: Problem, story: Story, sum: Sum, spread: Spread | null, trimmed: readonly TrimmedPose[], without: readonly { point: number; p: Float64Array }[]): Suspicion[] {
    const left = story.marks.flatMap((_, i) => (story.wrong.has(i) ? [] : [i]));
    const drop = (i: number): Suspicion => ({ change: { ...story, wrong: new Set([...story.wrong, i]) }, needed: droppingAll(story.wrong.size + 1, story.marks.length) - droppingAll(story.wrong.size, story.marks.length) });
    const swap = (i: number, j: number): Suspicion => {
        const marks = [...story.marks], [a, b] = [marks[i], marks[j]];
        marks[i] = { ...a, u: b.u, v: b.v };
        marks[j] = { ...b, u: a.u, v: a.v };
        return { change: { ...story, marks, swapped: [...story.swapped, [i, j]] }, needed: SWAP };
    };
    const pairs = left.flatMap((i) => left.flatMap((j) => (i < j && story.marks[i].photo === story.marks[j].photo ? [[i, j]] : [])));
    const odd = trimmed.flatMap(({ p, out: [i, j] }) => [drop(i), drop(j), swap(Math.min(i, j), Math.max(i, j))].map((suspicion) => ({ ...suspicion, starts: [p] })));
    if (problem.photos.length === 1) return [...left.map(drop), ...pairs.map(([i, j]) => swap(i, j)), ...odd];
    const far = without.flatMap(({ point, p }) => left.filter((i) => story.marks[i].point === point).map((i) => ({ ...drop(i), starts: [p] })));
    if (!spread) return [...far, ...odd];
    const { residual: r, hat, width } = hatOf(sum, story.p, (sum.terms as readonly Fact[]).filter((fact) => fact.about === "mark"), spread);
    const h = (a: number, b: number) => hat[a * width + b];
    const won = left.map((mark, n) => {
        // rᵀ (1 − H)⁻¹ r over the mark's two numbers.
        const k = n * 2, a = 1 - h(k, k) + 1e-6, b = -h(k, k + 1), d = 1 - h(k + 1, k + 1) + 1e-6;
        return { mark, by: (d * r[k] ** 2 - 2 * b * r[k] * r[k + 1] + a * r[k + 1] ** 2) / Math.max(1e-9, a * d - b * b) };
    });
    const lost = pairs.map(([i, j]) => {
        const [m, n] = [left.indexOf(i) * 2, left.indexOf(j) * 2], [a, b] = [story.marks[i], story.marks[j]];
        const du = (a.u - b.u) * SOLVING[MARKS], dv = (a.v - b.v) * SOLVING[MARKS];
        const at = [m, m + 1, n, n + 1], by = [du, dv, -du, -dv];
        return { i, j, by: at.reduce((total, x, p) => total + 2 * by[p] * r[x] + at.reduce((sum, y, q) => sum + by[p] * by[q] * ((x === y ? 1 : 0) - h(x, y)), 0), 0) };
    });
    return [
        ...far,
        ...odd,
        ...won.sort((a, b) => b.by - a.by).slice(0, 5).map(({ mark }) => drop(mark)),
        ...lost.sort((a, b) => a.by - b.by).slice(0, 4).map(({ i, j }) => swap(i, j)),
    ];
}

/** How large each kind of error is by what is left over, what it was expected to be counting as a few marks more. */
function weighed(sum: Sum, p: Float64Array, spread: Spread): number[] {
    const used = usedBy(sum, p, spread);
    return sum.weights.map((weight, group) => {
        if (group === FIRM) return weight;
        const terms = sum.terms.filter((term) => term.group === group);
        const count = terms.reduce((total, term) => total + term.count, 0);
        const squares = costOf({ terms, weights: SOLVING }, p);
        return SOLVING[group] / Math.sqrt((PRIOR[group] + squares) / (PRIOR[group] + Math.max(0, count - used[group])));
    });
}

/** Whether a photo came out as taken from under the floor, up through it, and nothing said it was. */
export function underFloor({ problem, p }: Solved, k: number): boolean {
    const { photos, cameras, lenses, points, settled, origin, scale, input } = problem, { name, from } = photos[k];
    if (!settled.y || elevationOf(axesOf(p, cameras[k])) > -2 * DEG) return false;
    if (typeof from === "object" && (from.elevation ?? 0) < 0) return false;
    if (input.relations?.some((relation) => "nearer" in relation && (relation.photo ?? name) === name)) return false;
    const height = eyeAt(p, cameras[k], lenses[k])[1];
    return height < -origin[1] / scale && !points.some((at) => p[at + 1] < height);
}
