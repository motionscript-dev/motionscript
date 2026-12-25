import { costOf, descend, type Sum } from "./least-squares";
import { ACROSS, axesOf, LOG_F, LOG_S, MARK_ERROR, MIDDLE, problemOf, setAxes, settle, spreadOf, type Fact, type Problem } from "./problem";
import { aboutY, DEG, dot, levelAxes, turn, turnBetween, type Axes, type Row } from "./view";

/**
 * Where to begin. A sum of squares only finds the bottom of the valley it starts in, so many views are tried a few steps
 * each, and the best ones that differ are kept.
 */

export interface Fit {
    p: Float64Array;
    cost: number;
}

/** Marks and guesses at this error while the right valley is looked for, wide enough for what a wrong start puts them at. */
export const LOOKING = [1 / 0.01, 1, 1];
export const SOLVING = [1 / MARK_ERROR, 1, 1];
const KEPT = 6;
/** Views closer than this are one. */
const APART = 8 * DEG;

const ORBITS = Array.from({ length: 12 }, (_, i) => i * 30);
const viewsAt = (elevations: readonly number[], orbits = ORBITS) => elevations.flatMap((elevation) => orbits.map((orbit) => levelAxes(orbit * DEG, elevation * DEG)));

export function sumOf(problem: Problem, facts: readonly Fact[], free: readonly number[], weights: readonly number[]): Sum {
    return { terms: facts, weights, free, settle: settle(problem.cameras) };
}

/** Each way the photos may lie in the model's space, best first, all of it taken into account; and where that was looked for from. */
export function beginnings(problem: Problem): { fits: Fit[]; seeds: Float64Array[] } {
    const starts = seeds(problem), found = starts.slice(0, 3).map((p) => p.slice());
    const sum = sumOf(problem, problem.facts, problem.free, SOLVING);
    const looking = sumOf(problem, problem.facts, problem.free, LOOKING);
    const fits = starts.flatMap((p) => {
        descend(looking, p, 6);
        const cost = descend(sum, p, 12);
        return Number.isFinite(cost) ? [{ p, cost }] : [];
    });
    return { fits: distinct(problem, fits, KEPT).map(({ p }) => ({ p, cost: descend(sum, p, 60) })).sort((a, b) => a.cost - b.cost), seeds: found };
}

export function distinct(problem: Problem, fits: readonly Fit[], most: number): Fit[] {
    const out: Fit[] = [];
    for (const fit of [...fits].sort((a, b) => a.cost - b.cost)) {
        if (out.length >= most) break;
        if (!out.some((other) => apart(problem, other.p, fit.p) < APART)) out.push(fit);
    }
    return out;
}

/** The largest turn between two answers' cameras. */
export function apart(problem: Problem, a: Float64Array, b: Float64Array): number {
    return Math.max(...problem.cameras.map((c) => turnBetween(axesOf(a, c), axesOf(b, c))));
}

function seeds(problem: Problem): Float64Array[] {
    const { photos, marks } = problem;
    const placed = problem.given.map((axes) => axes.every(Boolean));
    const held = photos.map((_, k) => marks.filter((mark) => mark.photo === k && placed[mark.point]));
    const counts = held.map((list) => new Set(list.map((mark) => mark.point)).size);
    const first = counts.indexOf(Math.max(...counts));
    if (counts[first] >= 4) return extend(problem, posesOf(problem, problem.start, first, placed, true).slice(0, KEPT).map((p) => ({ p, cost: 0 })), [first], placed).map((fit) => fit.p);
    if (photos.length > 1) {
        const loose = fromPairs(problem);
        if (loose.length > 0) return loose;
    }
    return fromNothing(problem);
}

/** Every view of photo `k` that fits the places in `p` of the points it shows, best first. A lens it shares is its to find only as the `first`. */
function posesOf(problem: Problem, p: Float64Array, k: number, placed: readonly boolean[], first = false): Float64Array[] {
    const c = problem.cameras[k], lens = problem.lenses[k];
    const facts = problem.facts.filter((fact) => (fact.about === "camera" && (fact.photo === k || fact.photo < 0)) || (fact.about === "mark" && fact.photo === k && placed[fact.points[0]]));
    const marks = problem.marks.filter((mark) => mark.photo === k && placed[mark.point]);
    const free = [0, 1, 2, 3, 4, 5].map((i) => c + i);
    if ((first || lens === c + LOG_F) && problem.free.includes(lens)) free.push(lens);
    const sum = sumOf(problem, facts, free, LOOKING);
    const places = marks.map((mark): Row => { const at = problem.points[mark.point]; return [p[at], p[at + 1], p[at + 2]]; });
    const tried = (views: readonly Axes[]) => {
        const rough = views.flatMap((axes) => {
            const q = p.slice();
            return faceTo(q, c, lens, axes, places, marks) ? [{ p: q, cost: descend(sum, q, 4) }] : [];
        }).filter((fit) => Number.isFinite(fit.cost)).sort((a, b) => a.cost - b.cost).slice(0, 14);
        const fits = rough.map(({ p: q }) => ({ p: q, cost: descend(sum, q, 25) })).sort((a, b) => a.cost - b.cost);
        return fits.filter((fit, i) => fits.findIndex((other) => turnBetween(axesOf(other.p, c), axesOf(fit.p, c)) < APART) === i);
    };
    let fits = tried(viewsAt([-25, 10, 40, 70]));
    // A photo on its side or upside down is worth asking for only when none held upright fits.
    if (!fits[0] || fits[0].cost > 40 * marks.length) {
        const turned = tried([90, 180, 270].flatMap((roll) => viewsAt([-10, 30, 65], ORBITS.filter((_, i) => i % 2 === 0)).map((axes) => turn(axes, [0, 0, roll * DEG]))));
        fits = [...fits, ...turned].sort((a, b) => a.cost - b.cost);
    }
    return fits.map((fit) => fit.p);
}

/** A view of one photo that fits all but two of its marks, and which two. */
export interface TrimmedPose {
    p: Float64Array;
    out: [number, number];
}

/** Views of photo `k` that fit all but two of its marks of the points `placed` in `start` (least trimmed squares): a wrong pair can pull every ordinary fit far away. */
export function trimmedPoses(problem: Problem, k: number, start: Float64Array, placed: readonly boolean[]): TrimmedPose[] {
    const marks = problem.marks.map((mark, i) => ({ mark, i })).filter(({ mark }) => mark.photo === k && placed[mark.point]);
    if (marks.length < 7) return [];
    const c = problem.cameras[k], lens = problem.lenses[k];
    const camera = problem.facts.filter((fact) => fact.about === "camera" && (fact.photo === k || fact.photo < 0));
    const facts = marks.map(({ mark }) => problem.facts.find((fact) => fact.about === "mark" && fact.photo === k && fact.points[0] === mark.point)!);
    const free = [0, 1, 2, 3, 4, 5].map((i) => c + i);
    if (lens === c + LOG_F && problem.free.includes(lens)) free.push(lens);
    const place = ({ point }: { point: number }): Row => { const at = problem.points[point]; return [start[at], start[at + 1], start[at + 2]]; };
    const fits = viewsAt([-10, 15, 45]).flatMap((axes) => {
        const p = start.slice();
        if (!faceTo(p, c, lens, axes, marks.map(({ mark }) => place(mark)), marks.map(({ mark }) => mark))) return [];
        let order = facts.map((_, i) => i), cost = Infinity;
        for (let round = 0; round < 4; round++) {
            const sum = sumOf(problem, [...camera, ...order.slice(0, -2).map((i) => facts[i])], free, LOOKING);
            cost = descend(sum, p, round < 3 ? 4 : 15);
            if (!Number.isFinite(cost)) return [];
            const each = facts.map((fact) => costOf({ terms: [fact], weights: LOOKING }, p));
            order = order.sort((a, b) => each[a] - each[b]);
        }
        return [{ p, cost, out: order.slice(-2).map((i) => marks[i].i) as [number, number] }];
    }).sort((a, b) => a.cost - b.cost);
    return fits.filter((fit, i) => fits.findIndex((other) => turnBetween(axesOf(other.p, c), axesOf(fit.p, c)) < APART) === i).slice(0, 4);
}

/** Sets the camera at `c` to look along `axes` with the size and place in the picture that fit best. */
function faceTo(p: Float64Array, c: number, lens: number, axes: Axes, places: readonly Row[], marks: readonly { u: number; v: number }[]): boolean {
    const n = marks.length;
    let mu = 0, mv = 0, ma = 0, mb = 0;
    const seen = places.map((x) => [dot(axes[0], x), dot(axes[1], x), dot(axes[2], x)]);
    marks.forEach((mark, i) => { mu += mark.u / n; mv += mark.v / n; ma += seen[i][0] / n; mb += seen[i][1] / n; });
    let cross = 0, own = 0, spread = 0;
    marks.forEach((mark, i) => {
        const a = seen[i][0] - ma, b = seen[i][1] - mb;
        cross += a * (mark.u - mu) + b * (mark.v - mv);
        own += a * a + b * b;
        spread += (mark.u - mu) ** 2 + (mark.v - mv) ** 2;
    });
    const s = Math.max(own > 1e-9 ? cross / own : 0, Math.sqrt(spread / Math.max(own, 1e-6)) * 0.5);
    if (!(s > 0)) return false;
    setAxes(p, c, axes);
    // Far enough back that every point is in front.
    const nearest = Math.min(...seen.map((x) => x[2]));
    const size = nearest < 0 ? Math.min(s, (0.6 / -nearest) * Math.exp(p[lens])) : s;
    p[c + ACROSS] = mu - p[c + MIDDLE] - size * ma;
    p[c + ACROSS + 1] = mv - p[c + MIDDLE + 1] - size * mb;
    p[c + LOG_S] = Math.log(size);
    return true;
}

/** Adds the photos not yet in, the one with the most placed points first, keeping the best few ways it all fits. */
function extend(problem: Problem, fits: Fit[], within: readonly number[], placed: readonly boolean[]): Fit[] {
    const taken = [...within];
    let known = placed;
    const add = (list: Fit[]) => {
        known = placed.map((is, i) => is || problem.marks.filter((mark) => mark.point === i && taken.includes(mark.photo)).length > 1);
        const inside = (fact: Fact) => (fact.photo < 0 || taken.includes(fact.photo)) && fact.about !== "turntable" && (fact.about !== "frame" || taken.length > 1);
        const facts = problem.facts.filter(inside);
        const reads = new Set(facts.flatMap((fact) => (fact.about === "loose" ? [] : fact.reads)));
        const free = problem.free.filter((slot) => reads.has(slot));
        const sum = sumOf(problem, facts, free, LOOKING);
        for (const fit of list) {
            placeOnRays(problem, fit.p, taken, placed);
            fit.cost = descend(sum, fit.p, 8);
        }
        return distinct(problem, list.filter((fit) => Number.isFinite(fit.cost)), KEPT);
    };
    let best = add(fits);
    while (taken.length < problem.photos.length) {
        const left = problem.photos.map((_, k) => k).filter((k) => !taken.includes(k));
        const count = (k: number) => problem.marks.filter((mark) => mark.photo === k && known[mark.point]).length;
        const next = left.sort((a, b) => count(b) - count(a))[0];
        const more = best.flatMap((fit) => posesOf(problem, fit.p, next, known).slice(0, 4).map((p) => ({ p, cost: 0 })));
        if (more.length === 0) return [];
        taken.push(next);
        best = add(more);
    }
    return best;
}

/** A start for each point nobody placed: where its rays pass closest, or on its one ray at the depth of the middle. */
function placeOnRays(problem: Problem, p: Float64Array, photos: readonly number[], placed: readonly boolean[]): void {
    problem.points.forEach((at, i) => {
        if (placed[i]) return;
        const rays = problem.marks.filter((mark) => mark.point === i && photos.includes(mark.photo)).map((mark) => rayOf(problem, p, mark.photo, mark.u, mark.v));
        if (rays.length === 0) return;
        const place = rays.length > 1 ? nearestTo(rays) : null;
        p.set(place ?? rays[0].middle, at);
    });
}

interface Ray {
    eye: Row;
    along: Row;
    /** Where it is as deep as the origin. */
    middle: Row;
}

function rayOf(problem: Problem, p: Float64Array, k: number, u: number, v: number): Ray {
    const c = problem.cameras[k];
    const [right, up, forward] = axesOf(p, c);
    const s = Math.exp(p[c + LOG_S]), f = Math.exp(p[problem.lenses[k]]);
    const a = u - p[c + MIDDLE], b = v - p[c + MIDDLE + 1];
    const back = f / s;
    const eye = [0, 1, 2].map((i) => -(right[i] * p[c + ACROSS] + up[i] * p[c + ACROSS + 1]) / s - forward[i] * back) as Row;
    const along = [0, 1, 2].map((i) => (right[i] * a + up[i] * b) / f + forward[i]) as Row;
    return { eye, along, middle: [0, 1, 2].map((i) => eye[i] + along[i] * back) as Row };
}

/** The place with the least squared distance to all rays; `null` where they are as good as parallel. */
function nearestTo(rays: readonly Ray[]): Row | null {
    const m = [0, 0, 0, 0, 0, 0], r = [0, 0, 0];
    for (const { eye, along } of rays) {
        const l = Math.hypot(...along), d = along.map((v) => v / l);
        const at = dot(eye, d as Row);
        m[0] += 1 - d[0] * d[0]; m[1] -= d[0] * d[1]; m[2] -= d[0] * d[2];
        m[3] += 1 - d[1] * d[1]; m[4] -= d[1] * d[2]; m[5] += 1 - d[2] * d[2];
        for (let i = 0; i < 3; i++) r[i] += eye[i] - d[i] * at;
    }
    const [a, b, c, d, e, f] = m;
    const A = d * f - e * e, B = c * e - b * f, C = b * e - c * d;
    const det = a * A + b * B + c * C;
    if (!(Math.abs(det) > 1e-4)) return null;
    return [
        (A * r[0] + B * r[1] + C * r[2]) / det,
        (B * r[0] + (a * f - c * c) * r[1] + (b * c - a * e) * r[2]) / det,
        (C * r[0] + (b * c - a * e) * r[1] + (a * d - b * b) * r[2]) / det,
    ];
}

/** Two photos of points nobody placed, then the others: structure from motion, with cameras that people hold. */
function fromPairs(problem: Problem): Float64Array[] {
    const { input, photos } = problem;
    const bare = problemOf({
        photos: photos.map(({ name, width, height, fov, crop }) => ({ name, width, height, fov, crop })),
        points: input.points.map(({ name, pixels }) => ({ name, pixels })),
        level: input.level, sameLens: input.sameLens || input.turntable,
    });
    const shows = photos.map((_, k) => new Set(bare.marks.filter((mark) => mark.photo === k).map((mark) => mark.point)));
    const shared = (a: number, b: number) => [...shows[a]].filter((i) => shows[b].has(i)).length;
    const pairs = photos.flatMap((_, a) => photos.flatMap((__, b): [number, number][] => (a < b && shared(a, b) >= 5 ? [[a, b]] : []))).sort((x, y) => shared(...y) - shared(...x));
    const best = pairs[0];
    if (!best) return [];
    // A wrong mark in the first pair can spoil it, so then one without its photos is asked, and one more.
    const others = pairs.slice(1).sort((x, y) => Number(x.some((k) => best.includes(k))) - Number(y.some((k) => best.includes(k))) || shared(...y) - shared(...x)).slice(0, 2);
    let found: Fit[] = [];
    for (const pair of [best, ...others]) {
        found = distinct(bare, [...found, ...fromPair(problem, bare, shows, pair)], KEPT);
        if (found.length > 0 && found[0].cost < bare.marks.length) break;
    }
    return found.flatMap(({ p }) => aligned(problem, bare, p));
}

function fromPair(problem: Problem, bare: Problem, shows: readonly ReadonlySet<number>[], pair: readonly [number, number]): Fit[] {
    const [a, b] = pair;
    const nobody = problem.points.map(() => false);
    const facts = bare.facts.filter((fact) => fact.photo < 0 || pair.includes(fact.photo));
    const both = new Set([...shows[a]].filter((i) => shows[b].has(i)));
    const free = bare.free.filter((slot) => pair.some((k) => slot >= bare.cameras[k] && slot < bare.cameras[k] + 9) || [...both].some((i) => slot >= bare.points[i] && slot < bare.points[i] + 3) || slot === bare.lens);
    const sum = sumOf(bare, facts.filter((fact) => fact.about !== "mark" || both.has(fact.points[0])), free, LOOKING);
    const starts: Fit[] = [];
    for (const orbit of [20, 45, 75, 105, 140, 180, -140, -105, -75, -45, -20]) {
        for (const [low, high] of [[8, 8], [30, 30], [5, 35], [35, 5]]) {
            const p = bare.start.slice();
            stand(bare, p, a, levelAxes(0, low * DEG), both);
            stand(bare, p, b, levelAxes(orbit * DEG, high * DEG), both);
            placeOnRays(bare, p, pair, nobody);
            const spread = spreadOf(p, bare.points.filter((_, i) => both.has(i)));
            if (!(spread > 1e-3)) continue;
            const cost = descend(sum, p, 6);
            if (Number.isFinite(cost)) starts.push({ p, cost });
        }
    }
    return extend(bare, distinct(bare, starts, KEPT + 2).map(({ p }) => ({ p, cost: descend(sum, p, 20) })), pair, nobody);
}

/** A camera that sees its marks around the origin, as large as points 1 apart from their middle are. */
function stand({ cameras, marks }: Problem, p: Float64Array, k: number, axes: Axes, points: ReadonlySet<number>): void {
    const c = cameras[k], own = marks.filter((mark) => mark.photo === k && points.has(mark.point)), n = own.length;
    const mu = own.reduce((sum, mark) => sum + mark.u, 0) / n, mv = own.reduce((sum, mark) => sum + mark.v, 0) / n;
    const spread = Math.sqrt(own.reduce((sum, mark) => sum + (mark.u - mu) ** 2 + (mark.v - mv) ** 2, 0) / n);
    setAxes(p, c, axes);
    p[c + ACROSS] = mu;
    p[c + ACROSS + 1] = mv;
    p[c + LOG_S] = Math.log(Math.max(spread, 1e-3) / Math.sqrt(2 / 3));
}

/** An answer in a space of its own, laid into the model's: by the places guessed, the mirrored pairs, the ground, the sides named. */
function aligned(problem: Problem, bare: Problem, from: Float64Array): Float64Array[] {
    const { points, given, input, photos } = problem;
    const relations = input.relations ?? [];
    const place = (i: number): Row => [from[bare.points[i]], from[bare.points[i] + 1], from[bare.points[i] + 2]];
    const at = (name: string) => place(problem.names.indexOf(name));
    const target = (i: number) => problem.start.subarray(points[i], points[i] + 3);
    const both = points.map((_, i) => i).filter((i) => given[i][0] && given[i][2]);

    let yaws: number[] = [];
    let size = 0;
    if (both.length > 1) {
        const mean = (read: (i: number) => number) => both.reduce((sum, i) => sum + read(i) / both.length, 0);
        const [mx, mz, tx, tz] = [mean((i) => place(i)[0]), mean((i) => place(i)[2]), mean((i) => target(i)[0]), mean((i) => target(i)[2])];
        let along = 0, across = 0, own = 0;
        for (const i of both) {
            const x = place(i)[0] - mx, z = place(i)[2] - mz, X = target(i)[0] - tx, Z = target(i)[2] - tz;
            along += x * X + z * Z;
            across += z * X - x * Z;
            own += x * x + z * z;
        }
        if (Math.hypot(along, across) > 1e-9) { yaws = [Math.atan2(across, along)]; size = Math.hypot(along, across) / own; }
    }
    if (yaws.length === 0) {
        let x = 0, z = 0;
        for (const relation of relations) {
            if (!("mirrored" in relation)) continue;
            const [a, b] = relation.mirrored.map(at);
            const d = relation.across === "z" ? [b[2] - a[2], a[0] - b[0]] : [b[0] - a[0], b[2] - a[2]];
            x += d[0];
            z += d[1];
        }
        // The first of a pair is at the smaller x, unless a side named for a photo says otherwise.
        if (Math.hypot(x, z) > 1e-6) yaws = photos.some((photo) => photo.from !== undefined) ? [Math.atan2(z, x), Math.atan2(z, x) + Math.PI] : [Math.atan2(z, x)];
        else if (photos.some((photo) => photo.lines?.some((line) => line.along === "x" || line.along === "z"))) yaws = ORBITS.map((orbit) => orbit * DEG);
        else yaws = [0];
    }
    if (!(size > 0)) {
        const ratios = relations.flatMap((relation) => {
            if (!("distance" in relation)) return [];
            const [a, b] = relation.between.map(at);
            return [relation.distance / problem.scale / Math.max(1e-6, Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]))];
        }).sort((a, b) => a - b);
        size = ratios[Math.floor(ratios.length / 2)] ?? 1;
    }
    const zero = problem.origin.map((v) => -v / problem.scale);
    return yaws.map((yaw) => {
        const turned = points.map((_, i) => aboutY(place(i), yaw).map((v) => v * size) as Row);
        const shift = [0, 1, 2].map((axis) => {
            const list = points.map((_, i) => i).filter((i) => given[i][axis]);
            if (list.length > 0) return list.reduce((sum, i) => sum + target(i)[axis] - turned[i][axis], 0) / list.length;
            const named = relations.flatMap((relation) => {
                if (axis === 1) return "ground" in relation ? relation.ground : [];
                if (("mirrored" in relation || "middle" in relation) && (relation.across ?? "x") === "xyz"[axis]) return "mirrored" in relation ? relation.mirrored : relation.middle;
                return [];
            }).map((name) => turned[problem.names.indexOf(name)][axis]);
            if (named.length > 0) return zero[axis] - named.reduce((a, b) => a + b, 0) / named.length;
            return -turned.reduce((sum, x) => sum + x[axis], 0) / turned.length;
        }) as Row;
        const p = problem.start.slice();
        if (problem.lens >= 0) p[problem.lens] = from[bare.lens];
        problem.photos.forEach((_, k) => {
            const c = problem.cameras[k], lens = problem.lenses[k];
            const s = Math.exp(from[c + LOG_S]), w = s / Math.exp(from[bare.lenses[k]]);
            const axes = axesOf(from, c).map((row) => aboutY(row, yaw)) as Axes;
            const deep = 1 - (w / size) * dot(axes[2], shift);
            setAxes(p, c, axes);
            p[c + LOG_S] = Math.log(s / size / deep);
            p[c + ACROSS] = (from[c + ACROSS] - (s / size) * dot(axes[0], shift)) / deep;
            p[c + ACROSS + 1] = (from[c + ACROSS + 1] - (s / size) * dot(axes[1], shift)) / deep;
            p[lens] = from[bare.lenses[k]];
            p[c + MIDDLE] = from[c + MIDDLE];
            p[c + MIDDLE + 1] = from[c + MIDDLE + 1];
        });
        points.forEach((slot, i) => {
            for (let axis = 0; axis < 3; axis++) if (problem.free.includes(slot + axis)) p[slot + axis] = turned[i][axis] + shift[axis];
        });
        return p;
    });
}

/** One photo with hardly a place known: every view is tried with the points on a sheet facing it, and what is said of them does the rest. */
function fromNothing(problem: Problem): Float64Array[] {
    const placed = problem.given.map((axes) => axes.every(Boolean));
    const all = new Set(problem.points.map((_, i) => i));
    const sum = sumOf(problem, problem.facts.filter((fact) => fact.about !== "turntable"), problem.free, LOOKING);
    const fits = viewsAt([5, 25, 50]).flatMap((axes) => {
        const p = problem.start.slice();
        problem.photos.forEach((_, k) => stand(problem, p, k, axes, all));
        placeOnRays(problem, p, problem.photos.map((_, k) => k), placed);
        const cost = descend(sum, p, 10);
        return Number.isFinite(cost) ? [{ p, cost }] : [];
    });
    return distinct(problem, fits, KEPT).map((fit) => fit.p);
}
