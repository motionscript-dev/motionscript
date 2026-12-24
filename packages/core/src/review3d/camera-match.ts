import { cameraOrbit } from "@/attributes/render3d/orbit";
import type { PerspectiveCameraData3D } from "@/render3d/camera";
import { resolveVector3, type Quaternion, type Vector3, type Vector3Input } from "@/render3d/vector3";

/**
 * The camera a photo was taken from, given where some of its pixels are on the model.
 *
 * With the points centred and scaled, a pixel is `(S·x + p) / (1 + w·z)`, `S` the size of the model in the picture and
 * `w` the strength of the perspective (one over the distance). A long lens only takes `w` toward 0 there, where focal
 * length and distance would each run off together. The focal length is `S / w`.
 */

/** One pair: a pixel of the photo (from its top left, y down) and the same spot on the model, in scene units. */
export interface CameraMatchPoint {
    name?: string;
    pixel: readonly [number, number];
    at: Vector3Input;
}

export interface CameraMatchOptions {
    /** The photo's size, in the pixels the points are given in. */
    width: number;
    height: number;
    /** The photo's vertical field of view in degrees, where it is known: then 4 points are enough. */
    fov?: number;
    /** Solve for a camera with no roll, the only kind a stage's `orbit` and `elevation` can hold. */
    level?: boolean;
}

export interface CameraMatchPointResult {
    name: string;
    pixel: [number, number];
    /** Where the solved camera sees the 3D point; `null` when it is behind the camera. */
    projected: [number, number] | null;
    /** Pixels between the two; `null` when the point is behind the camera. */
    error: number | null;
    /** The camera was solved without this pair as given, because the others agree and it does not. */
    suspect: boolean;
}

export interface CameraMatch {
    /** Ready for `Scene3D.camera` or a component's `ctx.camera`: position, orientation (roll included) and field of view. */
    camera: PerspectiveCameraData3D & { position: Vector3; quaternion: Quaternion; fov: number };
    position: Vector3;
    /** The point straight ahead, at the depth of the middle of the points. */
    target: Vector3;
    /** Degrees the camera is turned counter-clockwise about its view direction. */
    roll: number;
    /** Vertical, in degrees. */
    fov: number;
    /** The same camera as a 3D stage's props, which have no roll. */
    stage: { orbit: number; elevation: number; zoom: number; target: Vector3; fov: number };
    /** In pixels, over the pairs the camera was solved from. */
    error: { mean: number; max: number };
    points: CameraMatchPointResult[];
    /** Names of two pairs whose pixels look exchanged. The camera was solved with them exchanged back. */
    swapped: [string, string] | null;
    /** Every point lies on one plane. */
    planar: boolean;
    /** How far off the answer may be (one standard deviation, degrees), if the pixels are as wrong as `error` says and by 2 px at least. `null` where the points do not settle it. */
    uncertainty: { direction: number | null; fov: number | null };
    /** A clearly different camera that fits about as well. */
    alternative: { position: Vector3; fov: number; error: number } | null;
    /** What to doubt and what to do about it, in words. */
    warnings: string[];
}

export type CameraMatchErrorCode = "TOO_FEW_POINTS" | "POINTS_ON_A_LINE" | "INVALID_POINT" | "NO_CAMERA";

export class CameraMatchError extends Error {
    override readonly name = "CameraMatchError";

    constructor(readonly code: CameraMatchErrorCode, message: string) {
        super(message);
    }
}

const DEG = Math.PI / 180;
const MIN_FOV = 1;
const MAX_FOV = 150;
const START_FOV = 45;
/** Fraction of the distance to the middle of the points that a point must keep in front of the camera. */
const MIN_DEPTH = 0.01;

type Row = [number, number, number];
/** Camera axes in the model's space: right, up, forward. */
type Axes = [Row, Row, Row];

const focalOf = (fov: number) => 0.5 / Math.tan((fov * DEG) / 2);
const fovOf = (f: number) => (2 * Math.atan(0.5 / f)) / DEG;
const dot = (a: Row, b: Row) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Row, b: Row): Row => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Row): Row => { const l = Math.hypot(...a); return [a[0] / l, a[1] / l, a[2] / l]; };
const clamp = (v: number, low: number, high: number) => Math.min(high, Math.max(low, v));
const toVector = ([x, y, z]: readonly number[]): Vector3 => ({ x, y, z });
const squares = (r: Float64Array) => dotAll(r, r);

interface Pose {
    axes: Axes;
    px: number;
    py: number;
    logS: number;
    w: number;
}

interface Pair {
    u: number;
    v: number;
    x: Row;
}

interface Problem {
    pairs: readonly Pair[];
    /** Focal length over the picture's height, when known. */
    f?: number;
    level: boolean;
}

interface Fit {
    pose: Pose;
    /** Sum of squared residuals, in picture heights. */
    rss: number;
}

export function matchCamera(points: readonly CameraMatchPoint[], options: CameraMatchOptions): CameraMatch {
    const { width, height, fov, level = false } = options;
    if (!(width > 0) || !(height > 0)) throw new CameraMatchError("INVALID_POINT", "The picture's width and height must be above 0.");
    if (fov !== undefined && !(fov >= MIN_FOV && fov <= MAX_FOV)) throw new CameraMatchError("INVALID_POINT", `The field of view must be ${MIN_FOV} to ${MAX_FOV} degrees.`);
    const names = points.map((p, i) => p.name ?? `point ${i + 1}`);
    const world = points.map((p) => resolveVector3(p.at));
    points.forEach((p, i) => {
        const w = world[i];
        if (![p.pixel[0], p.pixel[1], w.x, w.y, w.z].every(Number.isFinite)) throw new CameraMatchError("INVALID_POINT", `${names[i]} needs a pixel [x, y] and a 3D point [x, y, z], all numbers.`);
    });
    const needed = fov === undefined ? 6 : 4;
    const distinct = new Set(world.map((p) => `${p.x},${p.y},${p.z}`)).size;
    if (distinct < needed) {
        throw new CameraMatchError("TOO_FEW_POINTS", fov === undefined
            ? `${distinct} different points given; 6 are needed, or 4 when the field of view is known.`
            : `${distinct} different points given; 4 are needed.`);
    }

    const centre: Row = [0, 0, 0];
    for (const p of world) { centre[0] += p.x / world.length; centre[1] += p.y / world.length; centre[2] += p.z / world.length; }
    const centred = world.map((p): Row => [p.x - centre[0], p.y - centre[1], p.z - centre[2]]);
    const scale = Math.sqrt(centred.reduce((sum, x) => sum + dot(x, x), 0) / centred.length);
    const spread = principalSpread(centred);
    if (spread[1] < 0.01 * spread[0]) throw new CameraMatchError("POINTS_ON_A_LINE", "The points lie on one line, which any camera can be turned about. Add points away from it.");
    const planar = spread[2] < 0.01 * spread[0];

    const pairs = points.map((p, i): Pair => ({
        u: (p.pixel[0] - width / 2) / height,
        v: (height / 2 - p.pixel[1]) / height,
        x: [centred[i][0] / scale, centred[i][1] / scale, centred[i][2] / scale],
    }));
    const f = fov === undefined ? undefined : focalOf(fov);
    const size = (f === undefined ? 7 : 6) - (level ? 1 : 0);

    let problem: Problem = { pairs, f, level };
    let fits = solve(problem);
    if (fits.length === 0) throw new CameraMatchError("NO_CAMERA", "No camera sees all the points in front of it at these pixels. Check the pairs.");
    let suspects: number[] = [];
    let swapped: [number, number] | null = null;
    const variance = (fit: Fit, count: number) => fit.rss / Math.max(1, 2 * count - size);
    if (Math.sqrt(2 * variance(fits[0], pairs.length)) > 0.006) {
        const better = explain(problem, variance(fits[0], pairs.length), size);
        if (better) ({ problem, fits, suspects, swapped } = better);
    }

    const { pose, rss } = fits[0];
    const { position, target, distance } = placeOf(pose, centre, scale);
    const [right, , forward] = pose.axes;
    const solvedFov = fovOf(Math.exp(pose.logS) / pose.w);
    const results = points.map((p, i): CameraMatchPointResult => {
        const at = project(pose, pairs[i].x);
        const projected: [number, number] | null = at && [width / 2 + at[0] * height, height / 2 - at[1] * height];
        return {
            name: names[i],
            pixel: [p.pixel[0], p.pixel[1]],
            projected,
            error: projected && Math.hypot(projected[0] - p.pixel[0], projected[1] - p.pixel[1]),
            suspect: suspects.includes(i),
        };
    });
    const used = problem.pairs.map((pair) => {
        const at = project(pose, pair.x);
        return at ? Math.hypot(at[0] - pair.u, at[1] - pair.v) * height : Infinity;
    });
    const mean = used.reduce((a, b) => a + b, 0) / used.length;
    const sigma = Math.max(Math.sqrt(rss / Math.max(1, 2 * problem.pairs.length - size)), 2 / height);
    const uncertainty = uncertaintyOf(problem, pose, sigma);

    const rms = (fit: Fit) => Math.sqrt(fit.rss / problem.pairs.length) * height;
    const other = fits.slice(1).find((fit) => turnBetween(fit.pose.axes, pose.axes) > 5 && rms(fit) <= Math.max(1.5 * rms(fits[0]), rms(fits[0]) + 1));
    const alternative = other
        ? { position: placeOf(other.pose, centre, scale).position, fov: fovOf(Math.exp(other.pose.logS) / other.pose.w), error: rms(other) }
        : null;

    const warnings: string[] = [];
    const named = (list: number[]) => list.map((i) => names[i]).join(" and ");
    if (swapped) warnings.push(`${names[swapped[0]]} and ${names[swapped[1]]} look exchanged: with their pixels the other way round every pair fits. The camera was solved that way.`);
    else if (suspects.length > 0) warnings.push(`${named(suspects)} ${suspects.length > 1 ? "do" : "does"} not fit the other pairs and ${suspects.length > 1 ? "were" : "was"} left out. Check the pixel and the 3D point.`);
    else if (mean > 0.01 * height) warnings.push(`The pairs do not agree on one camera (${mean.toFixed(0)} px on average). Check the ones with the largest error, the model's proportions there, and that the photo is not cropped off centre.`);
    if (uncertainty.fov === null) {
        warnings.push(planar
            ? "The points lie on one plane, seen too square-on to tell the lens from the distance. Add a point in front of or behind the plane, or give the field of view."
            : "The points do not settle the field of view. Add points nearer to and further from the camera, or give the field of view.");
    } else if (fov === undefined && uncertainty.fov > Math.max(5, solvedFov * 0.25)) {
        warnings.push(`The field of view is a rough guess (${solvedFov.toFixed(0)}° ± ${uncertainty.fov.toFixed(0)}°). Add points nearer to and further from the camera${planar ? ", off the one plane they are on," : ""} or give the field of view.`);
    }
    if (uncertainty.direction === null || uncertainty.direction > 2) {
        warnings.push(`The view direction may be off by ${uncertainty.direction === null ? "any amount" : `about ${uncertainty.direction.toFixed(0)}°`}. Add points, spread over the picture and in depth.`);
    }
    if (alternative) warnings.push(`A second camera, at ${[alternative.position.x, alternative.position.y, alternative.position.z].map((n) => n.toFixed(2)).join(", ")}, fits about as well. Add a point ${planar ? "off the plane the others are on" : "away from the others"} to tell them apart.`);

    const roll = rollOf(right, forward);
    const elevation = -Math.asin(clamp(forward[1], -1, 1)) / DEG;
    const orbit = Math.atan2(-forward[0], -forward[2]) / DEG;
    if (Math.abs(roll) > 1) warnings.push(`The camera is rolled ${roll.toFixed(1)}°, which a stage's orbit and elevation cannot hold. Solve it level to get one they can.`);
    return {
        camera: { type: "perspective", position, quaternion: quaternionOf(pose.axes), fov: solvedFov },
        position,
        target,
        roll,
        fov: solvedFov,
        stage: { orbit: cameraOrbit(orbit), elevation, zoom: distance, target, fov: solvedFov },
        error: { mean, max: Math.max(...used) },
        points: results,
        swapped: swapped && [names[swapped[0]], names[swapped[1]]],
        planar,
        uncertainty,
        alternative,
        warnings,
    };
}

/**
 * Which pairs to doubt when they do not all fit: two exchanged, one wrong, or two wrong. A story has to cut the
 * variance tenfold and leave equations to spare, since fewer pairs always fit better.
 */
function explain(problem: Problem, variance: number, size: number): { problem: Problem; fits: Fit[]; suspects: number[]; swapped: [number, number] | null } | null {
    const { pairs } = problem;
    const n = pairs.length;
    let best: { problem: Problem; suspects: number[]; swapped: [number, number] | null } | null = null;
    let lowest = variance / 10;
    const consider = (list: Pair[], suspects: number[], swapped: [number, number] | null) => {
        const spare = 2 * list.length - size;
        if (spare < 2) return;
        const next = { ...problem, pairs: list };
        const fit = solve(next)[0];
        if (!fit || fit.rss / spare >= lowest) return;
        lowest = fit.rss / spare;
        best = { problem: next, suspects, swapped };
    };
    const without = (...drop: number[]) => pairs.filter((_, i) => !drop.includes(i));
    for (let i = 0; i < n; i++) consider(without(i), [i], null);
    // Pairs of pairs grow with the square: past this many points two wrong ones already stand out by their error.
    if (n <= 16) {
        for (let i = 0; i < n; i++) {
            for (let j = i + 1; j < n; j++) {
                const list = [...pairs];
                list[i] = { ...pairs[i], u: pairs[j].u, v: pairs[j].v };
                list[j] = { ...pairs[j], u: pairs[i].u, v: pairs[i].v };
                consider(list, [i, j], [i, j]);
            }
        }
        if (!best) for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) consider(without(i, j), [i, j], null);
    }
    const found = best as { problem: Problem; suspects: number[]; swapped: [number, number] | null } | null;
    return found && { ...found, fits: solve(found.problem) };
}

/** Every distinct camera a start led to, best first. */
function solve(problem: Problem): Fit[] {
    const onward = (poses: readonly (Pose | null)[], steps: number) => poses
        .flatMap((pose) => (pose && refine(problem, pose, steps)) ?? [])
        .sort((a, b) => a.rss - b.rss);
    const first = onward((problem.level ? LEVEL_STARTS : STARTS).map((axes) => startAt(problem, axes)), 3);
    const rough = onward(first.slice(0, 24).map((fit) => fit.pose), 6);
    const out: Fit[] = [];
    let refined = 0;
    for (const start of rough) {
        if (refined >= 10) break;
        if (out.some((fit) => turnBetween(fit.pose.axes, start.pose.axes) < 1)) continue;
        refined++;
        const fit = refine(problem, start.pose, 80);
        if (fit) out.push(fit);
    }
    out.sort((a, b) => a.rss - b.rss);
    return out.filter((fit, i) => out.findIndex((o) => turnBetween(o.pose.axes, fit.pose.axes) < 1) === i);
}

/** The size and place in the picture that fit best at this orientation, seen through a middling lens. */
function startAt(problem: Problem, axes: Axes): Pose | null {
    const { pairs } = problem;
    const n = pairs.length;
    let mu = 0, mv = 0;
    for (const p of pairs) { mu += p.u / n; mv += p.v / n; }
    let cross = 0, own = 0, seen = 0;
    for (const p of pairs) {
        const a = dot(axes[0], p.x), b = dot(axes[1], p.x);
        cross += a * (p.u - mu) + b * (p.v - mv);
        own += a * a + b * b;
        seen += (p.u - mu) ** 2 + (p.v - mv) ** 2;
    }
    const fallback = Math.sqrt(seen / Math.max(own, 1e-6)) * 0.5;
    const s = Math.max(own > 1e-9 ? cross / own : 0, fallback);
    if (!(s > 0)) return null;
    // Far enough back that every point is in front.
    const nearest = Math.min(...pairs.map((p) => dot(axes[2], p.x)));
    const f = problem.f ?? focalOf(START_FOV);
    const w = Math.min(s / f, nearest < 0 ? 0.6 / -nearest : Infinity);
    return { axes, px: mu, py: mv, logS: Math.log(problem.f === undefined ? s : w * f), w };
}

/** Levenberg-Marquardt over the turn, the place, the size and the perspective. `null` when a point is behind the start. */
function refine(problem: Problem, start: Pose, steps: number): Fit | null {
    let pose = start;
    let residuals = residualsOf(problem, pose);
    if (!residuals) return null;
    let rss = squares(residuals);
    let damping = 1e-3;
    for (let step = 0; step < steps; step++) {
        const jacobian = jacobianOf(problem, pose, residuals);
        if (!jacobian) break;
        const size = jacobian.length;
        const normal = jacobian.map((a) => jacobian.map((b) => dotAll(a, b)));
        const gradient = jacobian.map((a) => -dotAll(a, residuals!));
        let moved = false;
        for (let attempt = 0; attempt < 8; attempt++) {
            const damped = normal.map((row, i) => row.map((v, j) => (i === j ? v * (1 + damping) + 1e-12 : v)));
            const delta = solveLinear(damped, gradient);
            const next = delta && moveBy(problem, pose, delta);
            const nextResiduals = next && residualsOf(problem, next);
            const nextRss = nextResiduals ? squares(nextResiduals) : Infinity;
            if (nextRss < rss) {
                const gain = (rss - nextRss) / rss;
                pose = next!;
                residuals = nextResiduals!;
                rss = nextRss;
                damping = Math.max(damping / 10, 1e-9);
                moved = gain > 1e-10 && size > 0;
                break;
            }
            damping *= 10;
        }
        if (!moved) break;
    }
    return { pose, rss };
}

/** One column per parameter: 3 turns (2 when level), 2 places, the size, and the perspective when the lens is unknown. */
function jacobianOf(problem: Problem, pose: Pose, base: Float64Array): Float64Array[] | null {
    const count = (problem.level ? 2 : 3) + 3 + (problem.f === undefined ? 1 : 0);
    const out: Float64Array[] = [];
    const h = 1e-6;
    for (let k = 0; k < count; k++) {
        const delta = new Array<number>(count).fill(0);
        delta[k] = h;
        const ahead = residualsOf(problem, moveBy(problem, pose, delta, false));
        delta[k] = -h;
        const behind = residualsOf(problem, moveBy(problem, pose, delta, false));
        if (!ahead || !behind) return null;
        out.push(base.map((_, i) => (ahead[i] - behind[i]) / (2 * h)));
    }
    return out;
}

function moveBy(problem: Problem, pose: Pose, delta: readonly number[], bounded = true): Pose {
    const turns = problem.level ? 2 : 3;
    const axes = problem.level ? turnLevel(pose.axes, delta[0], delta[1]) : turn(pose.axes, [delta[0], delta[1], delta[2]]);
    const logS = pose.logS + delta[turns + 2];
    const s = Math.exp(logS);
    let w = problem.f === undefined ? pose.w + delta[turns + 3] : s / problem.f;
    if (bounded && problem.f === undefined) w = clamp(w, s / focalOf(MIN_FOV), s / focalOf(MAX_FOV));
    return { axes, px: pose.px + delta[turns], py: pose.py + delta[turns + 1], logS, w };
}

function project(pose: Pose, x: Row): [number, number] | null {
    const depth = 1 + pose.w * dot(pose.axes[2], x);
    if (!(depth > MIN_DEPTH)) return null;
    const s = Math.exp(pose.logS);
    return [(s * dot(pose.axes[0], x) + pose.px) / depth, (s * dot(pose.axes[1], x) + pose.py) / depth];
}

function residualsOf(problem: Problem, pose: Pose): Float64Array | null {
    const out = new Float64Array(problem.pairs.length * 2);
    for (let i = 0; i < problem.pairs.length; i++) {
        const pair = problem.pairs[i];
        const at = project(pose, pair.x);
        if (!at) return null;
        out[i * 2] = at[0] - pair.u;
        out[i * 2 + 1] = at[1] - pair.v;
    }
    return out;
}

function uncertaintyOf(problem: Problem, pose: Pose, sigma: number): { direction: number | null; fov: number | null } {
    const residuals = residualsOf(problem, pose);
    const jacobian = residuals && jacobianOf(problem, pose, residuals);
    if (!jacobian) return { direction: null, fov: null };
    const turns = problem.level ? 2 : 3;
    const normal = jacobian.map((a) => jacobian.map((b) => dotAll(a, b)));
    const columns = normal.map((_, i) => solveLinear(normal, normal.map((__, j) => (i === j ? 1 : 0))));
    if (columns.some((c) => c === null)) return { direction: null, fov: null };
    const at = (i: number, j: number) => columns[i]![j] * sigma * sigma;
    let direction = 0;
    for (let i = 0; i < turns; i++) direction += at(i, i);
    const degrees = Math.sqrt(Math.max(0, direction)) / DEG;
    let fov = 0;
    if (problem.f === undefined) {
        // log f = log S - log w
        const s = turns + 2, w = turns + 3;
        const logF = at(s, s) - (2 * at(s, w)) / pose.w + at(w, w) / pose.w ** 2;
        const angle = fovOf(Math.exp(pose.logS) / pose.w);
        fov = Math.sqrt(Math.max(0, logF)) * Math.sin(angle * DEG) / DEG;
    }
    return { direction: degrees < 90 ? degrees : null, fov: fov < 90 ? fov : null };
}

function placeOf(pose: Pose, centre: Row, scale: number): { position: Vector3; target: Vector3; distance: number } {
    const s = Math.exp(pose.logS);
    const [right, up, forward] = pose.axes;
    const across = [0, 1, 2].map((i) => (right[i] * pose.px + up[i] * pose.py) / s);
    const target = [0, 1, 2].map((i) => centre[i] - across[i] * scale);
    const distance = scale / pose.w;
    const position = target.map((v, i) => v - forward[i] * distance);
    return { position: toVector(position), target: toVector(target), distance };
}

function rollOf(right: Row, forward: Row): number {
    const across = Math.hypot(forward[0], forward[2]);
    // Straight up or down has no horizon to be level with.
    if (across < 1e-6) return 0;
    const level: Row = [-forward[2] / across, 0, forward[0] / across];
    return Math.atan2(dot(right, cross(level, forward)), dot(right, level)) / DEG;
}

function levelAxes(yaw: number, pitch: number): Axes {
    const forward: Row = [-Math.sin(yaw) * Math.cos(pitch), -Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)];
    const right: Row = [Math.cos(yaw), 0, -Math.sin(yaw)];
    return [right, cross(right, forward), forward];
}

function turnLevel(axes: Axes, dYaw: number, dPitch: number): Axes {
    const [right, , forward] = axes;
    const limit = 89.9 * DEG;
    return levelAxes(Math.atan2(-right[2], right[0]) + dYaw, clamp(-Math.asin(clamp(forward[1], -1, 1)) + dPitch, -limit, limit));
}

/** Turned by the rotation vector `r`, given in the camera's own axes. */
function turn(axes: Axes, r: Row): Axes {
    const angle = Math.hypot(...r);
    if (angle < 1e-15) return axes;
    const k: Row = [r[0] / angle, r[1] / angle, r[2] / angle];
    const c = Math.cos(angle), s = Math.sin(angle);
    const m = [0, 1, 2].map((i): Row => {
        const e: Row = [i === 0 ? 1 : 0, i === 1 ? 1 : 0, i === 2 ? 1 : 0];
        const x = cross(k, e);
        return [0, 1, 2].map((j) => e[j] * c + x[j] * s + k[j] * k[i] * (1 - c)) as Row;
    });
    const row = (i: number): Row => [0, 1, 2].map((j) => m[i][0] * axes[0][j] + m[i][1] * axes[1][j] + m[i][2] * axes[2][j]) as Row;
    const right = unit(row(0));
    const first = row(1);
    const lean = dot(first, right);
    const up = unit([first[0] - right[0] * lean, first[1] - right[1] * lean, first[2] - right[2] * lean]);
    return [right, up, cross(up, right)];
}

const LEVEL_STARTS: Axes[] = [-60, -25, 0, 25, 60].flatMap((pitch) => Array.from({ length: 12 }, (_, i) => levelAxes(i * 30 * DEG, pitch * DEG)));
const STARTS: Axes[] = [-75, -30, 0, 30, 75].flatMap((pitch) =>
    Array.from({ length: Math.abs(pitch) > 60 ? 3 : 8 }, (_, i) => levelAxes((i * 360 * DEG) / (Math.abs(pitch) > 60 ? 3 : 8), pitch * DEG))
        .flatMap((axes) => [0, 90, 180, 270].map((roll) => turn(axes, [0, 0, roll * DEG]))));

/** Degrees of the one rotation between two orientations. */
function turnBetween(a: Axes, b: Axes): number {
    const trace = dot(a[0], b[0]) + dot(a[1], b[1]) + dot(a[2], b[2]);
    return Math.acos(clamp((trace - 1) / 2, -1, 1)) / DEG;
}

function quaternionOf([right, up, forward]: Axes): Quaternion {
    // A camera looks down its own -z.
    const [a, b, c] = [right, up, forward.map((v) => -v)];
    const trace = a[0] + b[1] + c[2];
    let q: [number, number, number, number];
    if (trace > 0) {
        const s = 2 * Math.sqrt(trace + 1);
        q = [(b[2] - c[1]) / s, (c[0] - a[2]) / s, (a[1] - b[0]) / s, s / 4];
    } else if (a[0] > b[1] && a[0] > c[2]) {
        const s = 2 * Math.sqrt(1 + a[0] - b[1] - c[2]);
        q = [s / 4, (b[0] + a[1]) / s, (c[0] + a[2]) / s, (b[2] - c[1]) / s];
    } else if (b[1] > c[2]) {
        const s = 2 * Math.sqrt(1 + b[1] - a[0] - c[2]);
        q = [(b[0] + a[1]) / s, s / 4, (c[1] + b[2]) / s, (c[0] - a[2]) / s];
    } else {
        const s = 2 * Math.sqrt(1 + c[2] - a[0] - b[1]);
        q = [(c[0] + a[2]) / s, (c[1] + b[2]) / s, s / 4, (a[1] - b[0]) / s];
    }
    return { x: q[0], y: q[1], z: q[2], w: q[3] };
}

/** Standard deviations along the points' own three axes, largest first (Jacobi eigenvalues of the covariance). */
function principalSpread(points: readonly Row[]): Row {
    const m = [0, 1, 2].map((i) => [0, 1, 2].map((j) => points.reduce((sum, p) => sum + p[i] * p[j], 0) / points.length));
    for (let sweep = 0; sweep < 20; sweep++) {
        for (const [p, q] of [[0, 1], [0, 2], [1, 2]] as const) {
            if (Math.abs(m[p][q]) < 1e-300) continue;
            const theta = Math.atan2(2 * m[p][q], m[p][p] - m[q][q]) / 2;
            const c = Math.cos(theta), s = Math.sin(theta);
            for (let k = 0; k < 3; k++) { const a = m[k][p], b = m[k][q]; m[k][p] = c * a + s * b; m[k][q] = c * b - s * a; }
            for (let k = 0; k < 3; k++) { const a = m[p][k], b = m[q][k]; m[p][k] = c * a + s * b; m[q][k] = c * b - s * a; }
        }
    }
    return [m[0][0], m[1][1], m[2][2]].map((v) => Math.sqrt(Math.max(0, v))).sort((a, b) => b - a) as Row;
}

/** Gaussian elimination with pivoting; `null` for a singular matrix. Rows are scaled first: the parameters are not alike in size. */
function solveLinear(matrix: readonly (readonly number[])[], right: readonly number[]): number[] | null {
    const n = right.length;
    const d = matrix.map((row, i) => 1 / Math.sqrt(Math.max(row[i], 1e-300)));
    const a = matrix.map((row, i) => [...row.map((v, j) => v * d[i] * d[j]), right[i] * d[i]]);
    for (let c = 0; c < n; c++) {
        let pivot = c;
        for (let r = c + 1; r < n; r++) if (Math.abs(a[r][c]) > Math.abs(a[pivot][c])) pivot = r;
        if (!(Math.abs(a[pivot][c]) > 1e-13)) return null;
        [a[c], a[pivot]] = [a[pivot], a[c]];
        for (let r = c + 1; r < n; r++) {
            const k = a[r][c] / a[c][c];
            for (let j = c; j <= n; j++) a[r][j] -= k * a[c][j];
        }
    }
    const out = new Array<number>(n).fill(0);
    for (let r = n - 1; r >= 0; r--) {
        let v = a[r][n];
        for (let j = r + 1; j < n; j++) v -= a[r][j] * out[j];
        out[r] = v / a[r][r];
    }
    return out.map((v, i) => v * d[i]);
}

function dotAll(a: ArrayLike<number>, b: ArrayLike<number>): number {
    let sum = 0;
    for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
    return sum;
}
