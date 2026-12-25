import { checkInput } from "./check";
import { groundNames, heldLevel, unevenGround } from "./ground";
import { costOf } from "./least-squares";
import { axesOf, FIRM, longOf, MARK_ERROR, refuse, wholeOf } from "./problem";
import { report, type Found } from "./report";
import { falseSaying, narrowed } from "./sayings";
import { badness, badnessIn, begin, doubted, dropping, explainsAll, finish, solve, SWAP, underFloor, type Begun, type Solved } from "./solve";
import { SOLVING } from "./start";
import type { Photo3D, PhotoInput3D, PhotoPixel3D, PhotoSolution3D } from "./types";
import { DEG, dot, elevationOf } from "./view";

/**
 * The camera of each photo and the places of the points marked in them, together: places that are only guessed, or not
 * known at all, move to where all photos and everything said of them agree best. Throws a `PhotoSolveError` for what
 * cannot be solved.
 */
export function solvePhotos3D(given: PhotoInput3D): PhotoSolution3D {
    checkInput(given);
    const found: Found = { mirrored: null, flipped: [], leftOut: [], cut: cutIn(given), exchanged: null };
    let input = found.cut.length === 0 ? given : { ...given, photos: given.photos.map((photo) => (found.cut.includes(photo.name) ? { ...photo, crop: true as const } : photo)) };
    let begun = begin(input);
    // A false word or a flipped photo bends everything, so both are asked for before any mark is blamed, and what explains most goes first.
    for (let round = 0; round < 3; round++) {
        const flipped = found.flipped.length > 0 || found.mirrored !== null ? null : flippedIn(input, begun);
        const lie = begun && found.leftOut.length < 2 ? falseSaying(input, begun) : null;
        if (flipped && !(lie && lie.badness < flipped.badness)) {
            ({ input, begun } = flipped);
            found.flipped = flipped.photos;
            found.mirrored = flipped.mirrored;
        } else if (lie) {
            ({ input, begun } = lie);
            found.leftOut.push({ said: narrowed(lie.said), or: lie.or.map((one) => narrowed([one])) });
        } else break;
    }
    if (!begun) {
        const name = oddOneOut(input);
        refuse("NO_CAMERA", name === null ? "No camera sees all the points in front of it at these pixels. Check that each mark is on the spot its name says." : `The marks in photo "${name}" do not go together with the others: without it there is an answer. Look for two that are exchanged or on another spot.`);
    }
    const solved = finish(begun, doubted(begun));
    const mirrored = found.mirrored === null ? mirroredIn(input, solved) : null;
    found.mirrored ??= mirrored?.photo ?? null;
    if (!mirrored && input.photos.length === 1 && underFloor(solved, 0)) {
        const other = exchangedIn(input, input.photos[0].name), answer = other && solve(other, false);
        if (answer && !underFloor(answer, 0)) found.exchanged = answer;
    }
    const answer = report(mirrored?.solved ?? solved, found), stands = groundNames(input);
    if (stands.length > 0 && !input.level && !mirrored && input.photos.length > 1) {
        const level = solve(heldLevel(input), false), uneven = level && unevenGround(stands, answer, report(level, found));
        if (uneven) answer.warnings.unshift(uneven);
    }
    return answer;
}

/** Photos of one lens that are of another shape than the rest, with nothing said of a crop: they must have been cut. */
function cutIn({ photos, sameLens, turntable }: PhotoInput3D): string[] {
    if (!sameLens && !turntable) return [];
    const shapeOf = (photo: Photo3D) => { const { width, height } = wholeOf(photo); return longOf(photo) / Math.min(width, height); };
    const alike = (a: Photo3D, b: Photo3D) => Math.abs(shapeOf(a) / shapeOf(b) - 1) < 0.01;
    const known = photos.filter((photo) => photo.crop !== true), loose = known.filter((photo) => photo.crop === undefined);
    const usual = known.map((photo) => ({ photo, count: known.filter((other) => alike(photo, other)).length })).sort((a, b) => b.count - a.count || Number(a.photo.crop === undefined) - Number(b.photo.crop === undefined))[0];
    if (!usual || usual.count === known.length) return [];
    return loose.filter((photo) => (usual.count === 1 && usual.photo.crop === undefined) || !alike(photo, usual.photo)).map((photo) => photo.name);
}

/** The photo without which the others agree best. */
function oddOneOut(input: PhotoInput3D): string | null {
    if (input.photos.length < 3) return null;
    const answers = input.photos.flatMap(({ name }) => {
        const points = input.points.map((point) => { const { [name]: _, ...pixels } = point.pixels; return { ...point, pixels }; });
        const rest = solve({ ...input, photos: input.photos.filter((photo) => photo.name !== name), points }, false);
        return rest ? [{ name, cost: costIn(rest) }] : [];
    });
    return answers.sort((a, b) => a.cost - b.cost)[0]?.name ?? null;
}

/** Two photos that share this many marks cannot be from much more than opposite sides of what they show. */
const SHARED = 5, OPPOSITE = 110 * DEG;

interface FlippedPhoto {
    photos: string[];
    mirrored: string | null;
    input: PhotoInput3D;
    begun: Begun;
    /** What it leaves unexplained, with what it had to win: comparable with that of a false saying. */
    badness: number;
}

/**
 * The photo that was flipped left to right as a picture, where flipping it back explains far more. Flipped, it seems taken
 * from the far side of the thing, through it, or where something said forbids that its marks are far off. Of a thing marked
 * alike on both sides that is the same as lefts and rights exchanged, the likelier slip (`mirrored`).
 */
function flippedIn(input: PhotoInput3D, begun: Begun | null): FlippedPhoto | null {
    const { photos, points } = input;
    if (photos.length < 2) return null;
    let order = photos.map((_, k) => k);
    if (begun) {
        const { problem: { cameras, facts, marks }, fits: [{ p }] } = begun;
        const shared = (a: number, b: number) => points.filter(({ pixels }) => pixels[photos[a].name] && pixels[photos[b].name]).length;
        const facing = (p: Float64Array, a: number) => order.filter((b) => a !== b && shared(a, b) >= SHARED && dot(axesOf(p, cameras[a])[2], axesOf(p, cameras[b])[2]) < Math.cos(OPPOSITE)).length;
        const through = (p: Float64Array) => order.some((a) => facing(p, a) > 0);
        const off = costOf({ terms: facts.filter((fact) => fact.about === "mark"), weights: SOLVING }, p);
        if (!through(p) && off < 2 * marks.length) return null;
        const story = doubted(begun);
        if (explainsAll(begun.problem, story) && !through(story.p)) return null;
        order = order.map((k) => ({ k, by: facing(p, k) })).sort((a, b) => b.by - a.by).map(({ k }) => k);
    }
    const told = begun ? badness(begun.problem, begun.problem.facts, begun.fits[0].p) : Infinity;
    const tried: FlippedPhoto[] = [];
    for (const k of order) {
        const { name } = photos[k], other = flip(input, name), again = begin(other);
        if (!again) continue;
        const left = badness(again.problem, again.problem.facts, again.fits[0].p) + dropping(again.problem.marks.length);
        if (left < told) tried.push({ photos: [name], mirrored: null, input: other, begun: again, badness: left });
        // Of three or more only the right one fits.
        if (left < told && photos.length > 2 && again.fits[0].cost < again.problem.marks.length) break;
    }
    tried.sort((a, b) => a.badness - b.badness);
    // One mark far off strains a sum as much, and is the simpler answer where it explains as much.
    if (tried.length === 0 || (begun && badnessIn(begun.problem, doubted(begun)) < tried[0].badness)) return null;
    const [{ photos: [name] }] = tried, other = exchangedIn(input, name), again = other && begin(other);
    const exchanged = again ? dropping(again.problem.marks.length) + badness(again.problem, again.problem.facts, again.fits[0].p) : Infinity;
    if (again && exchanged < tried[0].badness + MIRROR) return { photos: [], mirrored: name, input: other, begun: again, badness: exchanged };
    // Two photos flipped are the mirror image of none flipped.
    return photos.length === 2 ? { ...tried[0], photos: [tried[0].photos[0], ...photos.map(({ name }) => name).filter((name) => name !== tried[0].photos[0])] } : tried[0];
}

function flip(input: PhotoInput3D, name: string): PhotoInput3D {
    const width = input.photos.find((photo) => photo.name === name)!.width;
    const over = ([x, y]: PhotoPixel3D): PhotoPixel3D => [width - x, y];
    return {
        ...input,
        points: input.points.map((point) => (point.pixels[name] ? { ...point, pixels: { ...point.pixels, [name]: over(point.pixels[name]) } } : point)),
        photos: input.photos.map((photo) => (photo.name !== name ? photo : {
            ...photo,
            crop: typeof photo.crop === "object" ? { ...photo.crop, x: photo.crop.width - photo.crop.x - width } : photo.crop,
            lines: photo.lines?.map((line) => ({ ...line, from: over(line.from), to: over(line.to) })),
            circles: photo.circles?.map((circle) => ({ ...circle, pixels: circle.pixels.map(over) })),
        })),
    };
}

/** What the other way round has to win. */
const MIRROR = 9;

/** The answer with one photo's left and right exchanged, where that explains far more. */
function mirroredIn(input: PhotoInput3D, solved: Solved): { photo: string; solved: Solved } | null {
    const { photos } = input;
    const cost = costIn(solved);
    if (photos.length === 1) {
        if (!input.points.some((point) => point.at)) return null;
    } else {
        // Its marks exchanged, a photo of a thing alike on both sides looks taken from below (the depth reversal of a flat view).
        const strained = strainOf(solved) > 1.6 || solved.wrong.size + solved.swapped.length > 1;
        // One such photo can turn the others over instead of itself, so then each is tried.
        if (!strained && !solved.problem.cameras.some((camera) => elevationOf(axesOf(solved.p, camera)) < -1 * DEG)) return null;
    }
    return photos.flatMap(({ name }) => {
        const other = exchangedIn(input, name), answer = other && solve(other, false);
        return answer && costIn(answer) + MIRROR < cost ? [{ photo: name, solved: answer }] : [];
    }).sort((a, b) => costIn(a.solved) - costIn(b.solved))[0] ?? null;
}

/** `input` with left and right the other way round in one photo: the guesses of an only photo, else the marks of the pairs. */
function exchangedIn(input: PhotoInput3D, name: string): PhotoInput3D | null {
    const { photos, points, relations = [] } = input;
    if (photos.length === 1 && points.some((point) => point.at)) {
        const across = relations.some((relation) => "mirrored" in relation && relation.across === "z") ? 2 : 0;
        return { ...input, points: points.map((point) => ({ ...point, at: point.at?.map((v, i) => (i === across && v !== null ? -v : v)) as typeof point.at })) };
    }
    const partner = new Map(relations.flatMap((relation) => ("mirrored" in relation ? [relation.mirrored, [relation.mirrored[1], relation.mirrored[0]] as const] : [])));
    if (partner.size === 0) return null;
    return {
        ...input,
        points: points.map((point) => {
            const twin = points.find((o) => o.name === partner.get(point.name));
            if (!twin) return point;
            const { [name]: _, ...pixels } = point.pixels;
            return { ...point, pixels: twin.pixels[name] ? { ...pixels, [name]: twin.pixels[name] } : pixels };
        }),
    };
}

/** Everything left unexplained, with what was explained away. */
function costIn({ problem, sum, p, wrong, swapped }: Solved): number {
    return costOf({ terms: sum.terms, weights: SOLVING }, p) + wrong.size * dropping(problem.marks.length) + swapped.length * SWAP;
}

/** How far marks, guesses and relations are from agreeing, 1 being what is expected of an eye. */
function strainOf({ sum, p, scales }: Solved): number {
    const firm = sum.terms.filter((term) => term.group === FIRM);
    const rest = costOf({ terms: firm, weights: [0, 0, 1] }, p) / Math.max(1, firm.length);
    return Math.sqrt(((scales.mark / MARK_ERROR) ** 2 + scales.guess ** 2 + rest) / 2);
}
