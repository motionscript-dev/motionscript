import { checkInput } from "./check";
import { costOf } from "./least-squares";
import { axesOf, FIRM, MARK_ERROR, refuse } from "./problem";
import { report } from "./report";
import { dropping, solve, SWAP, type Solved } from "./solve";
import { SOLVING } from "./start";
import type { PhotoInput3D, PhotoSolution3D } from "./types";
import { DEG, elevationOf } from "./view";

/**
 * The camera of each photo and the places of the points marked in them, together: places that are only guessed, or not
 * known at all, move to where all photos and everything said of them agree best. Throws a `PhotoSolveError` for what
 * cannot be solved.
 */
export function solvePhotos3D(input: PhotoInput3D): PhotoSolution3D {
    checkInput(input);
    const solved = solve(input);
    if (!solved) {
        const name = oddOneOut(input);
        refuse("NO_CAMERA", name === null ? "No camera sees all the points in front of it at these pixels. Check that each mark is on the spot its name says." : `The marks in photo "${name}" do not go together with the others: without it there is an answer. Look for two that are exchanged or on another spot.`);
    }
    const mirrored = mirroredIn(input, solved);
    return report(mirrored?.solved ?? solved, mirrored?.photo ?? null);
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

/** What the other way round has to win. */
const MIRROR = 9;

/** The answer with one photo's left and right exchanged, where that explains far more. */
function mirroredIn(input: PhotoInput3D, solved: Solved): { photo: string; solved: Solved } | null {
    const { photos, points, relations = [] } = input;
    const cost = costIn(solved);
    const other = (photo: string, exchanged: PhotoInput3D) => {
        const answer = solve(exchanged, false);
        return answer && costIn(answer) + MIRROR < cost ? { photo, solved: answer } : null;
    };
    if (photos.length === 1) {
        if (!points.some((point) => point.at)) return null;
        const across = relations.some((relation) => "mirrored" in relation && relation.across === "z") ? 2 : 0;
        return other(photos[0].name, { ...input, points: points.map((point) => ({ ...point, at: point.at?.map((v, i) => (i === across && v !== null ? -v : v)) as typeof point.at })) });
    }
    const partner = new Map(relations.flatMap((relation) => ("mirrored" in relation ? [relation.mirrored, [relation.mirrored[1], relation.mirrored[0]] as const] : [])));
    if (partner.size === 0) return null;
    // Its marks exchanged, a photo of a thing alike on both sides looks taken from below (the depth reversal of a flat view).
    const strained = strainOf(solved) > 1.6 || solved.wrong.size + solved.swapped.length > 1;
    // One such photo can turn the others over instead of itself, so then each is tried.
    if (!strained && !solved.problem.cameras.some((camera) => elevationOf(axesOf(solved.p, camera)) < -1 * DEG)) return null;
    return photos.map(({ name }) => other(name, {
        ...input,
        points: points.map((point) => {
            const twin = points.find((o) => o.name === partner.get(point.name));
            if (!twin) return point;
            const { [name]: _, ...pixels } = point.pixels;
            return { ...point, pixels: twin.pixels[name] ? { ...pixels, [name]: twin.pixels[name] } : pixels };
        }),
    })).filter((answer) => answer !== null).sort((a, b) => costIn(a.solved) - costIn(b.solved))[0] ?? null;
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
