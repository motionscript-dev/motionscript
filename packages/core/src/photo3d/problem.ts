import type { Term } from "./least-squares";
import { PhotoSolveError, type Photo3D, type PhotoInput3D, type PhotoLine3D, type PhotoRelation3D, type PhotoSide3D } from "./types";
import { DEG, elevationOf, rollOf, squared, turn, type Axes, type Row } from "./view";

/**
 * What is known of some photos, as one sum of squares: a bundle adjustment with everything a person says of the thing
 * beside the marks (guessed places, mirrored pairs, a ground, the usual lens), each counted by how far off it may be.
 *
 * With the points centred and scaled, a pixel is `(S·x + p) / (1 + w·z)`, `S` the size of the model in the picture and
 * `w` the strength of the perspective (one over the distance). A long lens only takes `w` toward 0 there, where focal
 * length and distance would each run off together. The focal length is `F = S / w`. Pictures are measured in their long
 * sides from the middle, y up.
 */

/** Slots of a camera's unknowns: a turn from its axes, its place across, `log S`, `log F`, the lens's middle, its axes. */
export const TURN = 0, ACROSS = 3, LOG_S = 5, LOG_F = 6, MIDDLE = 7, AXES = 9, CAMERA_SLOTS = 18;

/** Groups of terms by how sure they are: marks, guessed places, the rest. */
export const MARKS = 0, GUESSES = 1, FIRM = 2;

/** A mark as it comes from an eye, in long sides of the photo: 4 px of 1600. */
export const MARK_ERROR = 0.0025;
/** How well a mirrored pair, a ground or a stated distance holds, as a share of the thing's size. */
const RELATION_ERROR = 0.004;
/** How far off a place guessed from a picture is, as a share of the thing's size. */
const USUAL_GUESS = 0.06;
/** Off a definition, which costs nothing to keep. */
const DEFINED = 1e-3;
/** A 43 mm lens on a full frame, and a factor of 1.6 either way: 28 to 70 mm. */
const USUAL_LENS = { log: Math.log(1.2), spread: 0.48 };
const MIN_DEPTH = 0.01;

export type Subject = "mark" | "guess" | "loose" | "relation" | "camera" | "line" | "circle" | "turntable" | "frame";

export interface Fact extends Term {
    about: Subject;
    /** The photo it belongs to, or −1. */
    photo: number;
    points: readonly number[];
    relation?: PhotoRelation3D;
    /** Of a relation: the length one of its numbers stands for. */
    length?: number;
    /** Which of {@link Problem.said} it comes from. */
    said?: number;
}

/** One thing said of the points or of the photos that may be false by itself. */
export type Saying = { relation: PhotoRelation3D; name?: string } | "turntable";

export interface Mark {
    photo: number;
    point: number;
    u: number;
    v: number;
}

export interface Problem {
    input: PhotoInput3D;
    photos: readonly Photo3D[];
    names: readonly string[];
    /** A place in the model's units is `origin + scale · x`. */
    origin: Row;
    scale: number;
    /** The thing's largest side, in the problem's own lengths. */
    size: number;
    start: Float64Array;
    /** Where each photo's camera begins among the unknowns, and where its `log F` is. */
    cameras: readonly number[];
    lenses: readonly number[];
    /** Of the lens that took them all, or −1. */
    lens: number;
    /** Where each point's x is; y and z follow. */
    points: readonly number[];
    /** Which coordinates of each point were given. */
    given: readonly (readonly boolean[])[];
    exact: readonly boolean[];
    marks: readonly Mark[];
    circles: readonly { photo: number; center: number; radius: number }[];
    facts: readonly Fact[];
    said: readonly Saying[];
    free: readonly number[];
    settled: { size: boolean; turn: boolean; x: boolean; y: boolean; z: boolean };
    /** Whether places or a rim's radius say how large it is, beside any distance. */
    sized: boolean;
}

const A = new Float64Array(9);

/** The axes of the camera at `c`, its turn taken in, into {@link A}. */
function readAxes(p: Float64Array, c: number): void {
    const rx = p[c], ry = p[c + 1], rz = p[c + 2], b = c + AXES;
    const angle = Math.sqrt(rx * rx + ry * ry + rz * rz);
    if (angle < 1e-15) {
        for (let i = 0; i < 9; i++) A[i] = p[b + i];
        return;
    }
    const x = rx / angle, y = ry / angle, z = rz / angle;
    const co = Math.cos(angle), s = Math.sin(angle), t = 1 - co;
    const m0 = co + x * x * t, m1 = z * s + x * y * t, m2 = -y * s + x * z * t;
    const m3 = -z * s + x * y * t, m4 = co + y * y * t, m5 = x * s + y * z * t;
    const m6 = y * s + x * z * t, m7 = -x * s + y * z * t, m8 = co + z * z * t;
    for (let j = 0; j < 3; j++) {
        const r = p[b + j], u = p[b + 3 + j], f = p[b + 6 + j];
        A[j] = m0 * r + m1 * u + m2 * f;
        A[3 + j] = m3 * r + m4 * u + m5 * f;
        A[6 + j] = m6 * r + m7 * u + m8 * f;
    }
}

export function axesOf(p: Float64Array, c: number): Axes {
    readAxes(p, c);
    return [[A[0], A[1], A[2]], [A[3], A[4], A[5]], [A[6], A[7], A[8]]];
}

export function setAxes(p: Float64Array, c: number, axes: Axes): void {
    axes.forEach((row, i) => p.set(row, c + AXES + i * 3));
    p.fill(0, c, c + 3);
}

const seen = new Float64Array(3);

/** Where the camera at `c` sees a place: u, v and depth into {@link seen}. */
function look(p: Float64Array, c: number, lens: number, x: number, y: number, z: number): boolean {
    readAxes(p, c);
    const s = Math.exp(p[c + LOG_S]);
    const depth = 1 + (s / Math.exp(p[lens])) * (A[6] * x + A[7] * y + A[8] * z);
    seen[2] = depth;
    if (!(depth > MIN_DEPTH)) return false;
    seen[0] = p[c + MIDDLE] + (s * (A[0] * x + A[1] * y + A[2] * z) + p[c + ACROSS]) / depth;
    seen[1] = p[c + MIDDLE + 1] + (s * (A[3] * x + A[4] * y + A[5] * z) + p[c + ACROSS + 1]) / depth;
    return true;
}

/** Where the camera at `c` stands. */
export function eyeAt(p: Float64Array, c: number, lens: number): Row {
    const [right, up, forward] = axesOf(p, c), s = Math.exp(p[c + LOG_S]);
    return [0, 1, 2].map((i) => -(right[i] * p[c + ACROSS] + up[i] * p[c + ACROSS + 1] + forward[i] * Math.exp(p[lens])) / s) as Row;
}

export function project(p: Float64Array, c: number, lens: number, x: ArrayLike<number>): { u: number; v: number; depth: number } | null {
    return look(p, c, lens, x[0], x[1], x[2]) ? { u: seen[0], v: seen[1], depth: seen[2] } : null;
}

export function settle(cameras: readonly number[]): (p: Float64Array) => void {
    return (p) => {
        for (const c of cameras) {
            if (p[c] === 0 && p[c + 1] === 0 && p[c + 2] === 0) continue;
            const b = c + AXES;
            const axes: Axes = [[p[b], p[b + 1], p[b + 2]], [p[b + 3], p[b + 4], p[b + 5]], [p[b + 6], p[b + 7], p[b + 8]]];
            setAxes(p, c, squared(turn(axes, [p[c], p[c + 1], p[c + 2]])));
        }
    };
}

/** Grows like `z` near 0 and hardly at all far off: a strong pull to the usual that a real exception can afford. */
const gentle = (z: number) => Math.sign(z) * Math.sqrt(3 * Math.log1p((z * z) / 3));

const SIDES: Record<PhotoSide3D, number> = { front: 0, right: 90, back: 180, left: -90 };
const slotRange = (from: number, count: number) => Array.from({ length: count }, (_, i) => from + i);
const largest = (list: readonly number[]) => list.reduce((a, b) => Math.max(a, b), 0);

/** The picture the lens drew, as far as a crop says, and where in it the photo is. */
export const wholeOf = (photo: Photo3D) => (typeof photo.crop === "object" ? photo.crop : { width: photo.width, height: photo.height, x: 0, y: 0 });

/** What a photo is measured in: the long side of the whole picture, so that one lens is one number however each photo was cut. */
export const longOf = (photo: Photo3D) => { const { width, height } = wholeOf(photo); return Math.max(width, height); };

/** A photo's pixel in long sides from the lens's middle (the photo's own where a crop does not say), y up. */
export function toPicture(photo: Photo3D, [x, y]: readonly [number, number]): [number, number] {
    const long = longOf(photo), whole = wholeOf(photo);
    return [(x + whole.x - whole.width / 2) / long, (whole.height / 2 - y - whole.y) / long];
}

export function fromPicture(photo: Photo3D, u: number, v: number): [number, number] {
    const long = longOf(photo), whole = wholeOf(photo);
    return [u * long + whole.width / 2 - whole.x, whole.height / 2 - v * long - whole.y];
}

/** `log F` of a field of view that was said. */
export const focalSaid = (photo: Photo3D) => Math.log(wholeOf(photo).height / longOf(photo) / 2 / Math.tan((photo.fov! * DEG) / 2));

/** The sum of squares for `input`, whose names and numbers have been checked. */
export function problemOf(input: PhotoInput3D): Problem {
    const { photos, points: list, relations = [] } = input;
    const names = list.map((point) => point.name);
    const indexOf = (name: string) => names.indexOf(name);
    const circlesGiven = photos.flatMap((photo, k) => (photo.circles ?? []).map((circle) => ({ photo: k, circle })));

    // Lengths: from what is given in units, else free, and then the points' own spread is 1.
    const known = [0, 1, 2].map((axis) => list.flatMap((point) => point.at?.[axis] ?? []));
    const reach = known.map((values) => (values.length > 0 ? Math.max(...values) - Math.min(...values) : 0));
    const distances = relations.flatMap((r) => ("distance" in r ? r.distance : []));
    const radii = circlesGiven.flatMap(({ circle }) => circle.radius ?? []);
    const sized = largest(reach) > 0 || radii.length > 0;
    const scale = largest(reach) > 0 ? Math.hypot(...reach) / 3 : distances.length > 0 ? largest(distances) / 2 : radii.length > 0 ? largest(radii) : 1;
    const origin = known.map((values) => (values.length > 0 ? values.reduce((a, b) => a + b, 0) / values.length : 0)) as Row;
    const guessedSize = largest(reach) > 0 ? largest(reach) / scale : 3;

    let slots = 0;
    const take = (count: number) => (slots += count) - count;
    const cameras = photos.map(() => take(CAMERA_SLOTS));
    const shared = Boolean(input.sameLens || input.turntable);
    const lens = shared ? take(1) : -1;
    // Of a photo cut out of who knows what, nobody knows how long the lens is in the photo's own lengths.
    const lenses = cameras.map((c, k) => (shared && photos[k].crop !== true ? lens : c + LOG_F));
    const points = list.map(() => take(3));
    const circles = circlesGiven.map(({ photo, circle }) => ({ photo, center: circle.center === undefined ? take(3) : points[indexOf(circle.center)], radius: take(1) }));
    const words = [...new Set(photos.flatMap((photo) => (photo.lines ?? []).map((line) => line.along)))].filter((word) => !(word in AXIS));
    const directions = new Map(words.map((word) => [word, take(3)]));
    const axle = input.turntable ? take(2) : -1;
    const start = new Float64Array(slots);
    const free: number[] = [];
    const facts: Fact[] = [];
    const said: Saying[] = [];
    const say = (about: Subject, group: number, photo: number, reads: readonly number[], count: number, write: Fact["write"], more: Partial<Fact> = {}) =>
        facts.push({ about, group, photo, reads, count, write, points: [], ...more });

    // Points.
    const given = list.map((point) => [0, 1, 2].map((axis) => typeof point.at?.[axis] === "number"));
    const exact = list.map((point, i) => point.within === 0 && given[i].every(Boolean));
    const echoes = echoesOf(list, relations);
    list.forEach((point, i) => {
        const at = points[i];
        for (let axis = 0; axis < 3; axis++) {
            const slot = at + axis, value = point.at?.[axis];
            const within = Array.isArray(point.within) ? point.within[axis] as number : point.within as number | undefined;
            if (typeof value !== "number") {
                free.push(slot);
                say("loose", FIRM, -1, [slot], 1, (p, out) => { out[0] = p[slot] / 30; return true; }, { points: [i] });
                continue;
            }
            const x = (value - origin[axis]) / scale;
            start[slot] = x;
            if (within === 0) continue;
            free.push(slot);
            if (echoes.has(`${i} ${axis}`)) continue;
            // `within` is about two deviations.
            const spread = within === undefined ? USUAL_GUESS * guessedSize : within / 2 / scale;
            say("guess", GUESSES, -1, [slot], 1, (p, out) => { out[0] = (p[slot] - x) / spread; return true; }, { points: [i] });
        }
    });

    // Cameras.
    const lensAt = (slot: number, photo: number, known: Photo3D | undefined) => {
        start[slot] = known ? focalSaid(known) : USUAL_LENS.log;
        if (known) return;
        free.push(slot);
        say("camera", FIRM, photo, [slot], 1, (p, out) => { out[0] = gentle((p[slot] - USUAL_LENS.log) / USUAL_LENS.spread); return true; });
    };
    if (shared) lensAt(lens, -1, photos.find((photo) => photo.fov !== undefined));
    photos.forEach((photo, k) => {
        const c = cameras[k], own = c + LOG_F;
        free.push(...slotRange(c, 6));
        if (!shared) lensAt(own, k, photo.fov === undefined ? undefined : photo);
        else if (lenses[k] === own) {
            start[own] = start[lens];
            free.push(own);
            // A part of the picture is seen through as long a lens or a longer one.
            say("camera", FIRM, k, [own, lens], 1, (p, out) => { const longer = p[own] - p[lens]; out[0] = longer < 0 ? longer / 0.03 : gentle(longer / 0.3); return true; });
        }
        const turns = slotRange(c, 3);
        const held = input.level;
        say("camera", FIRM, k, turns, 1, (p, out) => {
            const axes = axesOf(p, c);
            const roll = rollOf(axes) * Math.hypot(axes[0][1], axes[1][1]);
            out[0] = held ? roll / DEFINED : gentle(roll / (4 * DEG));
            return true;
        });
        const from = typeof photo.from === "string" ? { orbit: 90 - SIDES[photo.from] } : photo.from;
        const usual = from?.elevation ?? 15, spread = from?.elevation === undefined ? 25 : 8;
        say("camera", FIRM, k, turns, 1, (p, out) => {
            out[0] = gentle((elevationOf(axesOf(p, c)) / DEG - usual) / spread);
            return true;
        });
        if (from?.orbit !== undefined) {
            const orbit = (90 - from.orbit) * DEG;
            say("camera", FIRM, k, turns, 1, (p, out) => {
                const { 2: forward } = axesOf(p, c);
                const off = Math.atan2(-forward[0], -forward[2]) - orbit;
                out[0] = (Math.atan2(Math.sin(off), Math.cos(off)) * Math.hypot(forward[0], forward[2])) / (20 * DEG);
                return true;
            });
        }
        if (photo.crop === true) {
            for (const slot of [c + MIDDLE, c + MIDDLE + 1]) {
                free.push(slot);
                say("camera", FIRM, k, [slot], 1, (p, out) => { out[0] = gentle(p[slot] / 0.08); return true; });
            }
        }
    });

    // Marks.
    const marks: Mark[] = [];
    list.forEach((point, i) => photos.forEach((photo, k) => {
        const pixel = point.pixels[photo.name];
        if (!pixel) return;
        const [u, v] = toPicture(photo, pixel);
        marks.push({ photo: k, point: i, u, v });
    }));
    for (const mark of marks) facts.push(markFact(mark, cameras[mark.photo], lenses[mark.photo], points[mark.point], photos[mark.photo]));

    // Relations.
    const firm = RELATION_ERROR * guessedSize;
    const at = (name: string) => points[indexOf(name)];
    const zero = origin.map((v) => -v / scale);
    for (const relation of relations) {
        /** `name`: whose part of it this is, where a list says it of each. */
        const about = (named: readonly string[], length: number, count: number, write: Fact["write"], name?: string) => {
            said.push({ relation, name });
            say("relation", FIRM, -1, named.flatMap((name) => slotRange(at(name), 3)), count, write, { relation, length, points: named.map(indexOf), said: said.length - 1 });
        };
        if ("mirrored" in relation) {
            const [a, b] = relation.mirrored.map(at), across = relation.across === "z" ? 2 : 0;
            about(relation.mirrored, firm * 1.5, 3, (p, out) => {
                for (let i = 0; i < 3; i++) out[i] = (i === across ? p[a + i] + p[b + i] - 2 * zero[i] : p[a + i] - p[b + i]) / (firm * 1.5);
                return true;
            });
            // Front and back of a like-sided thing look alike to every other fact: the first of a pair is at the smaller x.
            if (photos.every((photo) => photo.from === undefined) && !relation.mirrored.some((name) => given[indexOf(name)][across])) {
                say("frame", FIRM, -1, [a + across, b + across], 1, (p, out) => { out[0] = Math.max(0, p[a + across] - p[b + across]) * 3; return true; }, { said: said.length - 1 });
            }
        } else if ("middle" in relation) {
            const across = relation.across === "z" ? 2 : 0;
            for (const name of relation.middle) { const a = at(name) + across; about([name], firm, 1, (p, out) => { out[0] = (p[a] - zero[across]) / firm; return true; }, name); }
        } else if ("ground" in relation) {
            for (const name of relation.ground) { const a = at(name) + 1; about([name], firm, 1, (p, out) => { out[0] = (p[a] - zero[1]) / firm; return true; }, name); }
        } else if ("above" in relation || "level" in relation) {
            const list = "above" in relation ? relation.above : relation.level, axes = "above" in relation ? [0, 2] : [1];
            for (const name of list.slice(1)) {
                const a = at(list[0]), b = at(name);
                about([list[0], name], firm * 1.5, axes.length, (p, out) => { axes.forEach((axis, i) => { out[i] = (p[a + axis] - p[b + axis]) / (firm * 1.5); }); return true; }, name);
            }
        } else if ("line" in relation) {
            const [first, second, ...rest] = relation.line, a = at(first), b = at(second);
            for (const name of rest) { const c = at(name); about([first, second, name], firm * 1.5, 3, (p, out) => offLine(p, a, b, c, firm * 1.5, out), name); }
        } else if ("plane" in relation) {
            const [first, second, third, ...rest] = relation.plane, a = at(first), b = at(second), c = at(third);
            for (const name of rest) { const d = at(name); about([first, second, third, name], firm * 2, 1, (p, out) => offPlane(p, a, b, c, d, firm * 2, out), name); }
        } else if ("nearer" in relation) {
            const [near, far] = relation.nearer.map(at), k = Math.max(0, photos.findIndex((photo) => photo.name === relation.photo)), c = cameras[k];
            // By a little at least: two as near as each other would not have been told apart.
            const least = 0.02 * guessedSize;
            // Of one photo it is what tells the view from its reverse, so that must not be the one to go.
            const several = photos.length > 1;
            if (several) said.push({ relation });
            say("relation", FIRM, k, [c, c + 1, c + 2, ...slotRange(near, 3), ...slotRange(far, 3)], 1, (p, out) => {
                readAxes(p, c);
                const deeper = A[6] * (p[far] - p[near]) + A[7] * (p[far + 1] - p[near + 1]) + A[8] * (p[far + 2] - p[near + 2]);
                out[0] = Math.min(0, deeper - least) / least;
                return true;
            }, { relation, length: least, points: relation.nearer.map(indexOf), said: several ? said.length - 1 : undefined });
        } else {
            const [a, b] = relation.between.map(at), length = relation.distance / scale, off = Math.max(RELATION_ERROR * length, 1e-4);
            about(relation.between, off, 1, (p, out) => { out[0] = (Math.hypot(p[a] - p[b], p[a + 1] - p[b + 1], p[a + 2] - p[b + 2]) - length) / off; return true; });
        }
    }

    // Edges and rims.
    photos.forEach((photo, k) => (photo.lines ?? []).forEach((line) => {
        const own = directions.get(line.along);
        if (own !== undefined && !free.includes(own)) {
            free.push(...slotRange(own, 3));
            start.set([0.6, 0, 0.8], own);
            say("line", FIRM, -1, slotRange(own, 3), 1, (p, out) => { out[0] = (Math.hypot(p[own], p[own + 1], p[own + 2]) - 1) / DEFINED; return true; });
        }
        facts.push(lineFact(line, photo, k, cameras[k], lenses[k], own));
    }));
    circlesGiven.forEach(({ photo: k, circle }, i) => {
        const { center, radius } = circles[i], photo = photos[k], lens = lenses[k], c = cameras[k];
        start[radius] = Math.log((circle.radius ?? scale) / scale);
        if (circle.radius === undefined) {
            free.push(radius);
            say("loose", FIRM, -1, [radius], 1, (p, out) => { out[0] = p[radius] / 3; return true; });
        }
        if (circle.center === undefined) {
            free.push(...slotRange(center, 3));
            for (const slot of slotRange(center, 3)) say("loose", FIRM, -1, [slot], 1, (p, out) => { out[0] = p[slot] / 30; return true; });
        }
        for (const pixel of circle.pixels) {
            const [u, v] = toPicture(photo, pixel);
            say("circle", MARKS, k, [...cameraReads(c, lens, photo), ...slotRange(center, 3), radius], 1, (p, out) => offCircle(p, c, lens, center, radius, u, v, out));
        }
    });

    if (input.turntable) {
        free.push(axle, axle + 1);
        said.push("turntable");
        for (const slot of [axle, axle + 1]) say("turntable", FIRM, -1, [slot], 1, (p, out) => { out[0] = p[slot] / 30; return true; });
        for (let k = 1; k < photos.length; k++) {
            const [a, b] = [cameras[0], cameras[k]];
            say("turntable", FIRM, k, [...slotRange(a, 6), ...slotRange(b, 6), ...new Set([lenses[0], lenses[k]]), axle, axle + 1], 5, (p, out) => {
                const first = stand(p, a, lenses[0], axle), other = stand(p, b, lenses[k], axle);
                for (let i = 0; i < 5; i++) out[i] = (first[i] - other[i]) / 0.002;
                return true;
            }, { said: said.length - 1 });
        }
    }

    // What nothing given settles is a definition: the first photo's side is the front, the middle is the origin.
    const names3 = (key: string) => relations.some((r) => key in r);
    const crosses = (axis: "x" | "z") => relations.some((r) => ("mirrored" in r || "middle" in r) && (r.across ?? "x") === axis);
    const settled = {
        size: sized || distances.length > 0,
        turn: exact.some(Boolean) || spreadsAcross(list) || relations.some((r) => "mirrored" in r) || photos.some((photo) => photo.lines?.some((line) => line.along === "x" || line.along === "z")),
        x: known[0].length > 0 || crosses("x"),
        y: known[1].length > 0 || names3("ground"),
        z: known[2].length > 0 || crosses("z"),
    };
    // By the points that two photos see: one that only a photo sees may lie anywhere along its line of sight, and would take the middle with it.
    const twice = points.filter((_, i) => marks.filter((mark) => mark.point === i).length > 1), firmly = twice.length > 2 ? twice : points;
    const all = firmly.flatMap((slot) => slotRange(slot, 3));
    const count = firmly.length;
    (["x", "y", "z"] as const).forEach((axis, i) => {
        if (settled[axis]) return;
        const reads = firmly.map((slot) => slot + i);
        say("frame", FIRM, -1, reads, 1, (p, out) => { out[0] = reads.reduce((sum, slot) => sum + p[slot], 0) / count / DEFINED; return true; });
    });
    if (!settled.size) {
        say("frame", FIRM, -1, all, 1, (p, out) => { out[0] = Math.log(spreadOf(p, firmly)) / DEFINED; return true; });
    }
    if (!settled.turn) {
        const k = Math.max(0, photos.findIndex((photo) => photo.from !== undefined)), c = cameras[k];
        const from = photos[k].from, orbit = (typeof from === "string" ? SIDES[from] : from?.orbit === undefined ? 0 : 90 - from.orbit) * DEG;
        say("frame", FIRM, -1, slotRange(c, 3), 1, (p, out) => {
            const { 2: forward } = axesOf(p, c);
            out[0] = Math.sin(Math.atan2(-forward[0], -forward[2]) - orbit) / DEFINED;
            return true;
        });
    }
    return { input, photos, names, origin, scale, size: guessedSize, start, cameras, lenses, lens, points, given, exact, marks, circles, facts, said, free, settled, sized };
}

/** Guesses that only repeat what a relation says (the other of a mirrored pair, a foot at 0): counted, they would make one guess look like two that agree. */
function echoesOf(points: PhotoInput3D["points"], relations: readonly PhotoRelation3D[]): Set<string> {
    const out = new Set<string>();
    const byName = new Map(points.map((point, i) => [point.name, i]));
    const value = (i: number, axis: number) => points[i].at?.[axis];
    const same = (a: number, b: number, axis: number, sign = 1) => {
        const [x, y] = [value(a, axis), value(b, axis)];
        if (typeof x === "number" && typeof y === "number" && Math.abs(x - sign * y) < 1e-9 && !out.has(`${a} ${axis}`)) out.add(`${b} ${axis}`);
    };
    const zero = (i: number, axis: number) => { if (value(i, axis) === 0) out.add(`${i} ${axis}`); };
    for (const relation of relations) {
        if ("ground" in relation) for (const name of relation.ground) zero(byName.get(name)!, 1);
        else if ("middle" in relation) for (const name of relation.middle) zero(byName.get(name)!, relation.across === "z" ? 2 : 0);
    }
    for (const relation of relations) {
        if ("mirrored" in relation) {
            const [a, b] = relation.mirrored.map((name) => byName.get(name)!), across = relation.across === "z" ? 2 : 0;
            for (let axis = 0; axis < 3; axis++) same(a, b, axis, axis === across ? -1 : 1);
        } else if ("above" in relation || "level" in relation) {
            const [first, ...rest] = ("above" in relation ? relation.above : relation.level).map((name) => byName.get(name)!);
            for (const i of rest) for (const axis of "above" in relation ? [0, 2] : [1]) same(first, i, axis);
        }
    }
    return out;
}

const AXIS: Record<string, number> = { x: 0, y: 1, z: 2 };

/** Two guesses apart on the ground say which way the thing faces. */
function spreadsAcross(points: PhotoInput3D["points"]): boolean {
    const across = points.flatMap(({ at }) => (at && typeof at[0] === "number" && typeof at[2] === "number" ? [[at[0], at[2]]] : []));
    return across.some(([x, z]) => Math.hypot(x - across[0][0], z - across[0][1]) > 0);
}

/** Root mean square distance from the points' middle. */
export function spreadOf(p: Float64Array, points: readonly number[]): number {
    const n = points.length;
    let total = 0;
    for (let axis = 0; axis < 3; axis++) {
        let mean = 0;
        for (const slot of points) mean += p[slot + axis] / n;
        for (const slot of points) total += (p[slot + axis] - mean) ** 2 / n;
    }
    return Math.sqrt(total);
}

function cameraReads(c: number, lens: number, photo: Photo3D): number[] {
    return [...slotRange(c, 6), lens, ...(photo.crop === true ? [c + MIDDLE, c + MIDDLE + 1] : [])];
}

export function markFact({ photo: k, point, u, v }: Mark, c: number, lens: number, at: number, photo: Photo3D): Fact {
    return {
        about: "mark", group: MARKS, photo: k, points: [point], count: 2,
        reads: [...cameraReads(c, lens, photo), at, at + 1, at + 2],
        write(p, out) {
            if (!look(p, c, lens, p[at], p[at + 1], p[at + 2])) return false;
            out[0] = seen[0] - u;
            out[1] = seen[1] - v;
            return true;
        },
    };
}

/** How far one end is off the line from the middle to where its direction vanishes. */
function lineFact({ from, to, along }: PhotoLine3D, photo: Photo3D, k: number, c: number, lens: number, own: number | undefined): Fact {
    const [au, av] = toPicture(photo, from), [bu, bv] = toPicture(photo, to);
    const mu = (au + bu) / 2, mv = (av + bv) / 2;
    const fixed = AXIS[along];
    return {
        about: "line", group: MARKS, photo: k, points: [], count: 1,
        reads: [...cameraReads(c, lens, photo), ...(own === undefined ? [] : slotRange(own, 3))],
        write(p, out) {
            readAxes(p, c);
            const f = Math.exp(p[lens]);
            const along3 = (row: number) => (own === undefined ? A[row + fixed] : A[row] * p[own] + A[row + 1] * p[own + 1] + A[row + 2] * p[own + 2]);
            const x = f * along3(0), y = f * along3(3), w = along3(6);
            // From the middle toward the vanishing point, times its depth, so a direction across the view is no exception.
            const dx = x - (mu - p[c + MIDDLE]) * w, dy = y - (mv - p[c + MIDDLE + 1]) * w;
            out[0] = (((au - mu) * dy - (av - mv) * dx) / (Math.hypot(dx, dy) || 1e-9)) * Math.SQRT2;
            return true;
        },
    };
}

/** Sampson's distance of a pixel from the ellipse a level circle is seen as. */
function offCircle(p: Float64Array, c: number, lens: number, center: number, radius: number, u: number, v: number, out: Float64Array): boolean {
    readAxes(p, c);
    const s = Math.exp(p[c + LOG_S]), w = s / Math.exp(p[lens]);
    const x = p[center], y = p[center + 1], z = p[center + 2];
    // The picture of (x + a, y, z + b) is H (a, b, 1).
    const h00 = s * A[0], h01 = s * A[2], h02 = s * (A[0] * x + A[1] * y + A[2] * z) + p[c + ACROSS];
    const h10 = s * A[3], h11 = s * A[5], h12 = s * (A[3] * x + A[4] * y + A[5] * z) + p[c + ACROSS + 1];
    const h20 = w * A[6], h21 = w * A[8], h22 = 1 + w * (A[6] * x + A[7] * y + A[8] * z);
    if (!(h22 > MIN_DEPTH)) return false;
    const q0 = u - p[c + MIDDLE], q1 = v - p[c + MIDDLE + 1];
    const a0 = h11 * h22 - h12 * h21, a1 = h02 * h21 - h01 * h22, a2 = h01 * h12 - h02 * h11;
    const b0 = h12 * h20 - h10 * h22, b1 = h00 * h22 - h02 * h20, b2 = h02 * h10 - h00 * h12;
    const g0 = h10 * h21 - h11 * h20, g1 = h01 * h20 - h00 * h21, g2 = h00 * h11 - h01 * h10;
    const a = a0 * q0 + a1 * q1 + a2, b = b0 * q0 + b1 * q1 + b2, g = g0 * q0 + g1 * q1 + g2;
    const rr = Math.exp(2 * p[radius]);
    const value = a * a + b * b - rr * g * g;
    const du = 2 * (a * a0 + b * b0 - rr * g * g0), dv = 2 * (a * a1 + b * b1 - rr * g * g1);
    out[0] = value / (Math.hypot(du, dv) || 1e-12);
    return true;
}

/** A turntable's camera, as the axle sees it: elevation, roll, and where the axle's foot is. The same in every photo. */
function stand(p: Float64Array, c: number, lens: number, axle: number): number[] {
    const axes = axesOf(p, c), x = p[axle], z = p[axle + 1];
    const s = Math.exp(p[c + LOG_S]);
    const along = (row: Row) => row[0] * x + row[2] * z;
    // The origin is F / S deep.
    return [
        elevationOf(axes), rollOf(axes),
        along(axes[0]) + p[c + ACROSS] / s, along(axes[1]) + p[c + ACROSS + 1] / s,
        Math.log(Math.exp(p[lens]) / s + along(axes[2])),
    ];
}

function offLine(p: Float64Array, a: number, b: number, c: number, spread: number, out: Float64Array): boolean {
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    const l = Math.hypot(ux, uy, uz) * spread + 1e-9;
    out[0] = (uy * vz - uz * vy) / l;
    out[1] = (uz * vx - ux * vz) / l;
    out[2] = (ux * vy - uy * vx) / l;
    return true;
}

function offPlane(p: Float64Array, a: number, b: number, c: number, d: number, spread: number, out: Float64Array): boolean {
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    out[0] = (nx * (p[d] - p[a]) + ny * (p[d + 1] - p[a + 1]) + nz * (p[d + 2] - p[a + 2])) / (Math.hypot(nx, ny, nz) * spread + 1e-9);
    return true;
}

export function refuse(code: PhotoSolveError["code"], message: string): never {
    throw new PhotoSolveError(code, message);
}
