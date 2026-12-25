import { cameraOrbit } from "@/attributes/render3d/orbit";
import { namesIn } from "./check";
import { deviationOf, leverageOf, spreadAt, type Spread, type Term } from "./least-squares";
import { ACROSS, axesOf, FIRM, fromPicture, LOG_F, LOG_S, markFact, MIDDLE, project, toPicture, type Fact } from "./problem";
import type { Solved } from "./solve";
import type { PhotoCamera3D, PhotoFrame3D, PhotoMark3D, PhotoPlace3D, PhotoRelation3D, PhotoSize3D, PhotoSolution3D } from "./types";
import { DEG, elevationOf, orbitOf, quaternionOf, rollOf, type Row } from "./view";

/** From one deviation to "9 times in 10", for a number, for two at once and for three. Set by simulation: the scale of the errors is itself estimated. */
const NINE_IN_TEN = [0, 1.85, 1.9, 1.85];
/** Past these an answer is no answer, in degrees. */
const UNSURE = 8, UNKNOWN = 45;
const vector = ([x, y, z]: Row) => ({ x, y, z });
const range = (from: number, count: number) => Array.from({ length: count }, (_, i) => from + i);
const list = (names: readonly string[]) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`);
const short = (n: number) => String(Number(n.toPrecision(3)));

export function report(solved: Solved, mirrored: string | null): PhotoSolution3D {
    const { problem, p, sum, spread, wrong } = solved;
    const { photos, names, points, cameras, lenses, settled, input } = problem;
    const units = unitsOf(solved);
    const within = (reads: readonly number[], value: (q: Float64Array) => number, count = 1) => (spread ? NINE_IN_TEN[count] * deviationOf(p, spread, reads, value) : Infinity);
    const angle = (value: number) => (value / DEG < UNKNOWN ? value / DEG : null);

    const places = points.map((at): Row => units.place([p[at], p[at + 1], p[at + 2]]));
    const middleOf = places.reduce<Row>((sum, x) => [sum[0] + x[0] / places.length, sum[1] + x[1] / places.length, sum[2] + x[2] / places.length], [0, 0, 0]);
    const extent = Math.max(...[0, 1, 2].map((i) => Math.max(...places.map((x) => x[i])) - Math.min(...places.map((x) => x[i]))));

    const markOf = (index: number): PhotoMark3D => {
        const { photo: k, point } = problem.marks[index], photo = photos[k];
        const at = points[point];
        const seen = project(p, cameras[k], lenses[k], [p[at], p[at + 1], p[at + 2]]);
        const pixel = input.points[point].pixels[photo.name] as [number, number];
        const to = seen && fromPicture(photo, seen.u, seen.v);
        const off = to && [to[0] - pixel[0], to[1] - pixel[1]] as [number, number];
        const fact = sum.terms.find((term) => { const f = term as Fact; return f.about === "mark" && f.photo === k && f.points[0] === point; });
        return {
            photo: photo.name, pixel: [pixel[0], pixel[1]], seen: to, off,
            offUnits: seen && off && (Math.hypot(...off) / Math.max(photo.width, photo.height)) * (seen.depth / Math.exp(p[cameras[k] + LOG_S])) * units.scale,
            wrong: wrong.has(index),
            unchecked: Boolean(fact && spread && !problem.given[point].some(Boolean) && leverageOf(sum, p, fact, spread) > 1.85),
        };
    };
    const solvedPoints = names.map((name, i): PhotoPlace3D => {
        const at = points[i], given = input.points[i].at;
        const off = spread ? NINE_IN_TEN[3] * Math.sqrt([0, 1, 2].reduce((total, axis) => total + deviationOf(p, spread, [at + axis], (q) => q[at + axis]) ** 2, 0)) * units.scale : Infinity;
        return {
            name, at: vector(places[i]),
            within: off < extent ? off : null,
            given: given ? [given[0], given[1], given[2]] : null,
            moved: given ? places[i].map((v, axis) => (given[axis] === null ? 0 : v - given[axis]!)) as Row : null,
            marks: problem.marks.flatMap((mark, index) => (mark.point === i ? [markOf(index)] : [])),
        };
    });

    const solvedCameras = photos.map((photo, k): PhotoCamera3D => {
        const c = cameras[k], lens = lenses[k], long = Math.max(photo.width, photo.height);
        const axes = axesOf(p, c), [right, up, forward] = axes;
        const s = Math.exp(p[c + LOG_S]), focal = Math.exp(p[lens]);
        // The depth of the points' middle, so that is what a stage's camera turns about.
        const depth = (focal / s) * (1 + (s / focal) * units.back(middleOf).reduce((sum, v, i) => sum + v * forward[i], 0));
        const eye = [0, 1, 2].map((i) => -(right[i] * p[c + ACROSS] + up[i] * p[c + ACROSS + 1]) / s - forward[i] * (focal / s)) as Row;
        const position = units.place(eye), target = units.place([0, 1, 2].map((i) => eye[i] + forward[i] * depth) as Row);
        const frame = frameOf(photo, p[c + MIDDLE] * long, p[c + MIDDLE + 1] * long);
        const tall = frame?.height ?? photo.height;
        const fovOf = (q: Float64Array) => 2 * Math.atan(tall / long / 2 / Math.exp(q[lens]));
        const fov = fovOf(p) / DEG;
        const turns = [c, c + 1, c + 2];
        const across = spread ? NINE_IN_TEN[2] * Math.hypot(...turns.slice(0, 2).map((slot) => deviationOf(p, spread, [slot], (q) => q[slot]))) : Infinity;
        const elevation = elevationOf(axes) / DEG;
        const errors = solvedPoints.flatMap((point) => point.marks.filter((mark) => mark.photo === photo.name && !mark.wrong)).map((mark) => (mark.off ? Math.hypot(...mark.off) : Infinity));
        const base = orbitOf(axes);
        const orbitWithin = within(turns, (q) => { const d = orbitOf(axesOf(q, c)) - base; return Math.atan2(Math.sin(d), Math.cos(d)); });
        return {
            photo: photo.name,
            size: { width: photo.width, height: photo.height },
            camera: { type: "perspective", position: vector(position), quaternion: quaternionOf(axes), fov },
            ...(frame && { frame }),
            position: vector(position), target: vector(target),
            roll: rollOf(axes) / DEG, fov,
            stage: { orbit: cameraOrbit(base / DEG), elevation, distance: depth * units.scale, target: vector(target), fov },
            error: { mean: errors.reduce((a, b) => a + b, 0) / Math.max(1, errors.length), max: Math.max(0, ...errors) },
            within: {
                direction: angle(across), orbit: angle(orbitWithin), elevation: angle(within(turns, (q) => elevationOf(axesOf(q, c)))),
                roll: angle(within(turns, (q) => rollOf(axesOf(q, c)))),
                fov: photo.fov !== undefined ? 0 : angle(within([lens], fovOf)),
                distance: settled.size ? (() => { const share = within([c + LOG_S, lens], (q) => q[lens] - q[c + LOG_S]); return share < 1 ? share * depth * units.scale : null; })() : null,
            },
            marks: errors.length,
        };
    });

    /** How far off a view may be against the other photos, whichever way all of them lean together. */
    const besides = (k: number) => {
        if (photos.length < 2 || !spread) return Infinity;
        const [own, other] = [cameras[k], cameras[k === 0 ? 1 : 0]], reads = [own, own + 1, own + 2, other, other + 1, other + 2];
        const off = [0, 1, 2].map((i) => deviationOf(p, spread, reads, (q) => { const [a, b] = [axesOf(q, own)[2], axesOf(q, other)[i]]; return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }));
        return (NINE_IN_TEN[2] * Math.hypot(...off)) / DEG;
    };

    const sizeOf = ([a, b]: readonly [string, string]): PhotoSize3D => {
        const [i, j] = [points[names.indexOf(a)], points[names.indexOf(b)]];
        const length = (q: Float64Array) => Math.hypot(q[i] - q[j], q[i + 1] - q[j + 1], q[i + 2] - q[j + 2]) * units.scale;
        const distance = length(p), off = within([...range(i, 3), ...range(j, 3)], length);
        return { between: [a, b], distance, within: off < distance ? off : null };
    };
    const pairs = [...(input.measure ?? []), ...(input.relations ?? []).flatMap((relation): (readonly [string, string])[] => {
        if ("mirrored" in relation) return [relation.mirrored];
        return "above" in relation ? relation.above.slice(1).map((name) => [relation.above[0], name] as const) : [];
    })];
    const broken = brokenIn(solved, units.scale);
    const used = solvedPoints.flatMap((point) => point.marks.filter((mark) => !mark.wrong && mark.off).map((mark) => Math.hypot(...mark.off!)));
    const other = solved.other;
    const answer: PhotoSolution3D = {
        cameras: solvedCameras, points: solvedPoints,
        sizes: pairs.filter((pair, i) => pairs.findIndex((o) => o[0] === pair[0] && o[1] === pair[1]) === i).map(sizeOf),
        circles: problem.circles.map(({ photo, center, radius }) => {
            const length = Math.exp(p[radius]) * units.scale, share = within([radius], (q) => q[radius]);
            return { photo: photos[photo].name, center: vector(units.place([p[center], p[center + 1], p[center + 2]])), radius: length, within: share < 1 ? share * length : null };
        }),
        settled: { size: settled.size, turn: settled.turn, place: settled.x && settled.y && settled.z },
        error: { mean: used.reduce((a, b) => a + b, 0) / Math.max(1, used.length), max: Math.max(0, ...used) },
        swapped: solved.swapped.map(([a, b]) => ({ photo: photos[problem.marks[a].photo].name, names: [names[problem.marks[a].point], names[problem.marks[b].point]] })),
        mirrored,
        broken,
        alternative: other && {
            cameras: photos.map((photo, k) => {
                const axes = axesOf(other.p, cameras[k]), long = Math.max(photo.width, photo.height);
                return { photo: photo.name, orbit: cameraOrbit(orbitOf(axes) / DEG), elevation: elevationOf(axes) / DEG, fov: (2 * Math.atan(photo.height / long / 2 / Math.exp(other.p[lenses[k]]))) / DEG };
            }),
            error: meanError(solved, other.p),
        },
        unsure: other !== null || solvedCameras.some(({ within: { direction } }, k) => (direction === null || direction > UNSURE) && !(besides(k) <= UNSURE)),
        warnings: [], improve: [],
    };
    answer.warnings = warningsOf(solved, answer, mirrored);
    const lean = Math.max(...solvedCameras.map(({ within: { direction } }) => direction ?? UNKNOWN));
    if (!answer.unsure && lean > UNSURE) answer.warnings.push(`The photos agree with each other, but all of it together may lean or be turned by ${lean.toFixed(0)}°. Say what stands on the ground, what is straight above what, or mark an upright edge.`);
    answer.improve = improvementsOf(solved, answer);
    return answer;
}

/** From the problem's lengths to the model's. Where nothing gave a size the thing's largest side is 1, and where nothing gave a ground it stands on 0. */
function unitsOf({ problem, p }: Solved): { scale: number; place(x: Row): Row; back(x: Row): Row } {
    const { origin, scale, settled, points } = problem;
    const side = (axis: number) => { const all = points.map((at) => p[at + axis]); return [Math.min(...all), Math.max(...all)]; };
    const k = settled.size ? scale : 1 / Math.max(...[0, 1, 2].map((axis) => { const [low, high] = side(axis); return high - low; }), 1e-9);
    const from: Row = settled.y ? origin : [origin[0], -side(1)[0] * k, origin[2]];
    return {
        scale: k,
        place: (x) => [from[0] + x[0] * k, from[1] + x[1] * k, from[2] + x[2] * k],
        back: (x) => [(x[0] - from[0]) / k, (x[1] - from[1]) / k, (x[2] - from[2]) / k],
    };
}

/** The whole picture with the lens's middle in its middle, where the photo's own middle is elsewhere. */
function frameOf(photo: { width: number; height: number; crop?: true | PhotoFrame3D }, right: number, up: number): PhotoFrame3D | undefined {
    if (typeof photo.crop === "object") return { width: photo.crop.width, height: photo.crop.height, x: photo.crop.x, y: photo.crop.y };
    if (photo.crop === undefined || Math.hypot(right, up) < 1) return undefined;
    const width = Math.round(photo.width + 2 * Math.abs(right)), height = Math.round(photo.height + 2 * Math.abs(up));
    return { width, height, x: Math.round(width / 2 - right - photo.width / 2), y: Math.round(height / 2 + up - photo.height / 2) };
}

function meanError({ problem, wrong }: Solved, p: Float64Array): number {
    const errors = problem.marks.flatMap((mark, i) => {
        if (wrong.has(i)) return [];
        const at = problem.points[mark.point], photo = problem.photos[mark.photo];
        const seen = project(p, problem.cameras[mark.photo], problem.lenses[mark.photo], [p[at], p[at + 1], p[at + 2]]);
        return seen ? Math.hypot(seen.u - mark.u, seen.v - mark.v) * Math.max(photo.width, photo.height) : [];
    });
    return errors.reduce((a, b) => a + b, 0) / Math.max(1, errors.length);
}

function brokenIn({ sum, p }: Solved, scale: number): { relation: PhotoRelation3D; by: number }[] {
    const out = new Map<PhotoRelation3D, number>(), values = new Float64Array(8);
    for (const term of sum.terms as readonly Fact[]) {
        if (term.about !== "relation" || !term.write(p, values)) continue;
        const off = Math.max(...values.subarray(0, term.count).map(Math.abs));
        if (off > 3.5) out.set(term.relation!, Math.max(out.get(term.relation!) ?? 0, off * term.length! * scale));
    }
    return [...out].map(([relation, by]) => ({ relation, by }));
}

function warningsOf({ problem, scales, wrong }: Solved, answer: PhotoSolution3D, mirrored: string | null): string[] {
    const { photos, names, marks, settled } = problem;
    const several = photos.length > 1;
    const of = (photo: string) => (several ? ` in photo "${photo}"` : "");
    const out: string[] = [];
    if (mirrored !== null) out.push(`Left and right look exchanged${of(mirrored)}: with its points mirrored everything fits far better. It was solved that way. Check which side is which.`);
    for (const { photo, names: [a, b] } of answer.swapped) out.push(`"${a}" and "${b}" look exchanged${of(photo)}: with their pixels the other way round everything fits. It was solved that way.`);
    for (const index of wrong) out.push(`"${names[marks[index].point]}"${of(photos[marks[index].photo].name)} does not fit the rest and was left out. Check that its pixel and its name are of one spot.`);
    if (answer.unsure && !(answer.alternative && answer.cameras.every(({ within: { direction } }) => direction !== null && direction <= UNSURE))) {
        const worst = answer.cameras.reduce((a, b) => ((b.within.direction ?? Infinity) > (a.within.direction ?? Infinity) ? b : a));
        out.push(`These points do not tell${several ? ` where photo "${worst.photo}" was taken from` : " where the photo was taken from"}: the view direction may be off by ${worst.within.direction === null ? "any amount" : `${worst.within.direction.toFixed(0)}°`}. Don't build on it yet; see what would improve it.`);
    }
    for (const camera of answer.cameras) {
        const long = Math.max(camera.size.width, camera.size.height);
        if (camera.error.mean > 0.012 * long) out.push(`The marks${of(camera.photo)} do not agree with the rest (${camera.error.mean.toFixed(0)} px on average). Check the ones furthest off.`);
        if (camera.fov < 12 && photos.some((photo) => photo.name === camera.photo && photo.fov === undefined)) out.push(`The lens${of(camera.photo)} came out very long (${camera.fov.toFixed(0)}° from top to bottom), which few photos are. More likely some places are wrong in depth. Give the field of view if you know it.`);
        else if (camera.within.fov === null || camera.within.fov > Math.max(8, camera.fov * 0.35)) out.push(`The lens${of(camera.photo)} is a rough guess (${camera.fov.toFixed(0)}°${camera.within.fov === null ? "" : ` ± ${camera.within.fov.toFixed(0)}°`}).`);
        if (settled.y && camera.position.y < 0 && camera.stage.elevation < -2 && !answer.points.some((point) => point.at.y < camera.position.y)) out.push(`The camera${of(camera.photo)} came out under the floor, looking up. Check for exchanged points: left for right, or near for far.`);
        if (Math.abs(camera.roll) > 1) out.push(`The camera${of(camera.photo)} is rolled ${camera.roll.toFixed(1)}°, which a stage's orbit and elevation cannot hold. Solve it level to get one they can.`);
    }
    if (scales.guess > 1.7 && problem.given.some((axes) => axes.some(Boolean))) out.push(`The guessed places are about ${scales.guess.toFixed(1)} times as far off as they were said to be. Take the solved ones.`);
    for (const { relation, by } of answer.broken) out.push(`${describe(relation)} does not hold in the ${several ? "photos" : "photo"}: it is off by ${short(by)}.`);
    if (answer.alternative) out.push(`A clearly different answer fits about as well: ${answer.alternative.cameras.map((c) => `${several ? `"${c.photo}" ` : ""}orbit ${c.orbit.toFixed(0)}, elevation ${c.elevation.toFixed(0)}`).join("; ")}. ${several ? "Mark more points the photos share" : "A second photo, or one point known in depth,"} would tell them apart.`);
    if (!settled.size) out.push("Nothing says how large the thing is, so its largest side is 1. Give one `distance`.");
    if (!settled.turn && photos.every((photo) => photo.from === undefined)) out.push(`Nothing says which side is the front, so photo "${photos[0].name}" was taken for it. Say \`from\` for one photo, or name a mirrored pair.`);
    return out;
}

function describe(relation: PhotoRelation3D): string {
    const names = list(namesIn(relation).map((name) => `"${name}"`));
    if ("mirrored" in relation) return `That ${names} mirror each other`;
    if ("middle" in relation) return `That ${names} is in the middle`;
    if ("ground" in relation) return `That ${names} is on the ground`;
    if ("above" in relation) return `That ${names} are straight above one another`;
    if ("level" in relation) return `That ${names} are at one height`;
    if ("line" in relation) return `That ${names} are on one line`;
    if ("plane" in relation) return `That ${names} are on one plane`;
    return `The distance of ${short(relation.distance)} between ${names}`;
}

/** What one more fact would do to the answer's looseness, tried on each fact that could be had, the best first. */
function improvementsOf(solved: Solved, answer: PhotoSolution3D): string[] {
    const { problem, sum, p, spread, wrong } = solved;
    const { photos, names, points, cameras, lenses, given, input } = problem;
    const out: string[] = [];
    const several = photos.length > 1;
    const loosest = Math.max(...answer.cameras.map((camera) => camera.within.direction ?? 90));
    if (!several && loosest > 3) out.push("Another photo of it from a side, with the same points marked: that is worth more than any better guess.");
    for (const index of wrong) out.push(`Mark "${names[problem.marks[index].point]}" again${several ? ` in photo "${photos[problem.marks[index].photo].name}"` : ""}.`);
    if (!spread) return out;
    const looseness = (s: Spread) => {
        const variance = (slot: number) => { const at = s.placeOf[slot]; return at < 0 ? 0 : s.covariance[at * s.size + at]; };
        const turns = cameras.reduce((total, c) => total + variance(c) + variance(c + 1), 0) / cameras.length;
        const places = points.reduce((total, at) => total + variance(at) + variance(at + 1) + variance(at + 2), 0) / points.length;
        return Math.sqrt(turns + places / problem.size ** 2);
    };
    const before = looseness(spread);
    const candidates: { text: string; kind: string; terms: Term[] }[] = [];
    const slot = (at: number, off: number): Term => { const value = p[at]; return { reads: [at], count: 1, group: FIRM, write(q, to) { to[0] = (q[at] - value) / off; return true; } }; };
    photos.forEach((photo, k) => {
        if (photo.fov === undefined && lenses[k] === cameras[k] + LOG_F) candidates.push({ kind: "lens", text: `The field of view${several ? ` of photo "${photo.name}"` : ""} (\`fov\`), if its lens is known.`, terms: [slot(lenses[k], 0.03)] });
        const shown = problem.marks.filter((mark) => mark.photo === k);
        if (several) points.forEach((at, i) => {
            if (shown.some((mark) => mark.point === i)) return;
            const seen = project(p, cameras[k], lenses[k], [p[at], p[at + 1], p[at + 2]]);
            const pixel = seen && fromPicture(photo, seen.u, seen.v);
            if (!pixel || pixel[0] < 0 || pixel[1] < 0 || pixel[0] > photo.width || pixel[1] > photo.height) return;
            const [u, v] = toPicture(photo, pixel);
            candidates.push({ kind: "mark", text: `"${names[i]}" marked in photo "${photo.name}" too, if it shows there (about ${pixel[0].toFixed(0)}, ${pixel[1].toFixed(0)}).`, terms: [markFact({ photo: k, point: i, u, v }, cameras[k], lenses[k], at, photo)] });
        });
    });
    points.forEach((at, i) => [0, 1, 2].forEach((axis) => {
        if (spread.placeOf[at + axis] < 0) return;
        candidates.push({
            kind: given[i][axis] ? "guess" : "place",
            text: `A surer ${["x", "y", "z"][axis]} for "${names[i]}" (${["how far to the side", "how high", "how far forward"][axis]} it is; now ${short(answer.points[i].at[(["x", "y", "z"] as const)[axis]])}).`,
            terms: [slot(at + axis, 0.004 * problem.size)],
        });
    }));
    const gains = candidates.map((candidate) => {
        const after = spreadAt(sum, p, candidate.terms);
        return { ...candidate, gain: after ? 1 - looseness(after) / before : 0 };
    }).filter(({ gain }) => gain > 0.08).sort((a, b) => b.gain - a.gain);
    const kinds = new Map<string, number>();
    for (const { kind, text } of gains) {
        if (out.length >= 3 || (kinds.get(kind) ?? 0) >= 2) continue;
        kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
        out.push(text);
    }
    if (out.length < 3 && !several && (input.relations ?? []).length === 0) out.push("What can be read off the picture (`relations`): mirrored pairs, what stands on the ground, what is straight above what.");
    return out.slice(0, 3);
}
