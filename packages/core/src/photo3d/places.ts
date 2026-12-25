import { deviationOf, type Spread } from "./least-squares";
import { axesOf, AXES, eyeAt, fromPicture, MIDDLE, project, toPicture } from "./problem";
import type { Solved } from "./solve";
import type { PhotoOn3D, PhotoSeen3D, PhotoSpot3D, PhotoSpotPlace3D } from "./types";
import { cross, DEG, dot, minus, unit, type Row } from "./view";

/** From the problem's lengths to the model's, and back. */
export interface Units {
    scale: number;
    place(x: Row): Row;
    back(x: Row): Row;
}

/** A place as a number made of the unknowns, and which of them it is made of. */
interface Known {
    reads: readonly number[];
    at(q: Float64Array): Row | null;
}

const AXIS = { x: 0, y: 1, z: 2 } as const;
/** Below this many degrees between the line of sight and what it is said to meet, a pixel more or less is far off. */
const SLANT = 12;

export interface Spots {
    places: PhotoSpotPlace3D[];
    warnings: string[];
    /** Where a point or a place is among the unknowns, for a length between two. */
    known(name: string): Known;
    /** The unknowns with those of the pixels after them, and how all of them may be off. */
    p: Float64Array;
    spread: Spread | null;
}

/**
 * Places read off one photo: where a pixel's line of sight meets what the place is said to lie on. They are worked out
 * from the solved cameras and points and move neither. Each pixel is two more unknowns, as sure as the marks were, so that
 * the error of a place, and of a length between two, has the camera's, the points' and the pixels' in it, shared ones once.
 */
export function placesOn({ problem, p: solved, spread: from, scales }: Solved, spots: readonly PhotoSpot3D[], units: Units, flipped: string | undefined): Spots {
    const { photos, names, points, cameras, lenses } = problem, first = solved.length;
    const p = new Float64Array(first + 2 * spots.length);
    p.set(solved);
    const spread = from && withPixels(from, first, spots.length, scales.mark);
    const found = new Map<string, Known>(names.map((name, i) => {
        const at = points[i];
        return [name, { reads: [at, at + 1, at + 2], at: (q) => [q[at], q[at + 1], q[at + 2]] }];
    }));
    const warnings: string[] = [], places: PhotoSpotPlace3D[] = [];
    const across = (photo: (typeof photos)[number], x: number) => (photo.name === flipped ? photo.width - x : x);
    const off = (reads: readonly number[], value: (q: Float64Array) => number) => (spread ? deviationOf(p, spread, reads, value) : Infinity);
    const xyz = (known: Known) => 1.85 * Math.hypot(...[0, 1, 2].map((axis) => off(known.reads, (q) => known.at(q)?.[axis] ?? 0))) * units.scale;

    const seenFrom = (known: Known): PhotoSeen3D[] => photos.flatMap((photo, k) => {
        const c = cameras[k], lens = lenses[k], reads = [...new Set([...known.reads, ...slots(c, lens)])];
        const pixel = (q: Float64Array) => { const at = known.at(q), seen = at && project(q, c, lens, at); return seen ? fromPicture(photo, seen.u, seen.v) : null; };
        const at = pixel(p);
        if (!at) return [];
        const within = 1.9 * Math.hypot(...[0, 1].map((i) => off(reads, (q) => pixel(q)?.[i] ?? at[i])));
        return [{ photo: photo.name, pixel: [across(photo, at[0]), at[1]], within: Number.isFinite(within) ? within : null, inside: at[0] >= 0 && at[1] >= 0 && at[0] <= photo.width && at[1] <= photo.height }];
    });

    spots.forEach((spot, i) => {
        if ("at" in spot) {
            const at = units.back([...spot.at]), known: Known = { reads: [], at: () => at };
            found.set(spot.name, known);
            places.push({ name: spot.name, at: { x: spot.at[0], y: spot.at[1], z: spot.at[2] }, within: 0, seen: seenFrom(known) });
            return;
        }
        const k = spot.photo === undefined ? 0 : photos.findIndex((photo) => photo.name === spot.photo), photo = photos[k], c = cameras[k], lens = lenses[k];
        const surface = surfaceOf(spot.on, found, units, c), own = first + 2 * i;
        if (!surface) return void warnings.push(`"${spot.name}" has no place, because what it lies on has none.`);
        [p[own], p[own + 1]] = toPicture(photo, [across(photo, spot.pixel[0]), spot.pixel[1]]);
        const sight = (q: Float64Array): { eye: Row; way: Row } => {
            const [right, up, forward] = axesOf(q, c), u = q[own] - q[c + MIDDLE], v = q[own + 1] - q[c + MIDDLE + 1], f = Math.exp(q[lens]);
            return { eye: eyeAt(q, c, lens), way: unit([0, 1, 2].map((j) => right[j] * u + up[j] * v + forward[j] * f) as Row) };
        };
        const known: Known = {
            reads: [...new Set([...surface.reads, ...slots(c, lens), own, own + 1])],
            at(q) {
                const { eye, way } = sight(q), far = surface.meets(q, eye, way);
                return far === null || !(far > 0) ? null : [eye[0] + way[0] * far, eye[1] + way[1] * far, eye[2] + way[2] * far];
            },
        };
        const at = known.at(p);
        if (!at) return void warnings.push(`"${spot.name}" has no place: from its pixel in photo "${photo.name}" the line of sight does not meet what it is said to lie on.`);
        found.set(spot.name, known);
        const [x, y, z] = units.place(at), within = xyz(known), slant = Math.asin(Math.min(1, Math.abs(dot(sight(p).way, surface.normal(p, at))))) / DEG;
        if (slant < SLANT) warnings.push(`"${spot.name}" is unsure: photo "${photo.name}" looks along what it lies on, at ${slant.toFixed(0)}°, so a pixel is far there. Read it in a photo that looks onto it.`);
        places.push({ name: spot.name, at: { x, y, z }, within: Number.isFinite(within) ? within : null, photo: photo.name, slant, seen: seenFrom(known) });
    });
    return { places, warnings, known: (name) => found.get(name) ?? { reads: [], at: () => null }, p, spread };
}

/** What a camera's picture is made of: all before its axes, which its turn is from. */
const slots = (c: number, lens: number) => [...Array.from({ length: AXES }, (_, i) => c + i), lens];

interface Surface {
    reads: readonly number[];
    /** How far along the line of sight it is met. */
    meets(q: Float64Array, eye: Row, way: Row): number | null;
    normal(q: Float64Array, at: Row): Row;
}

function surfaceOf(on: PhotoOn3D, found: ReadonlyMap<string, Known>, units: Units, camera: number): Surface | null {
    const flat = (reads: readonly number[], plane: (q: Float64Array) => { at: Row; normal: Row }): Surface => ({
        reads, normal: (q) => plane(q).normal,
        meets(q, eye, way) {
            const { at, normal } = plane(q), toward = dot(way, normal);
            return Math.abs(toward) < 1e-9 ? null : dot(minus(at, eye), normal) / toward;
        },
    });
    if (on === "ground" || on === "middle") return surfaceOf(on === "ground" ? { y: 0 } : { x: 0 }, found, units, camera);
    if ("plane" in on) {
        const corners = on.plane.map((name) => found.get(name));
        if (corners.some((one) => one === undefined)) return null;
        const reads = corners.flatMap((one) => one!.reads);
        return flat(reads, (q) => throughAll(corners.map((one) => one!.at(q)!)));
    }
    if ("beside" in on) {
        const one = found.get(on.beside);
        return one ? flat([...one.reads, camera, camera + 1, camera + 2], (q) => ({ at: one.at(q)!, normal: axesOf(q, camera)[2] })) : null;
    }
    if ("distance" in on) {
        const one = found.get(on.from), radius = on.distance / units.scale;
        return one ? {
            reads: one.reads, normal: (q, at) => unit(minus(at, one.at(q)!)),
            // Of the two it goes through, the one that shows.
            meets(q, eye, way) { const to = minus(one.at(q)!, eye), along = dot(to, way), rest = radius ** 2 - dot(to, to) + along ** 2; return rest < 0 ? null : along - Math.sqrt(rest); },
        } : null;
    }
    const axis = AXIS["x" in on ? "x" : "y" in on ? "y" : "z"], where = (on as Partial<Record<keyof typeof AXIS, number | string>>)[(["x", "y", "z"] as const)[axis]]!;
    const normal = [0, 1, 2].map((i) => Number(i === axis)) as Row;
    if (typeof where === "number") { const at = units.back([where, where, where]); return flat([], () => ({ at, normal })); }
    const one = found.get(where);
    return one ? flat(one.reads, (q) => ({ at: one.at(q)!, normal })) : null;
}

/** The plane nearest to all of `corners` (Newell's method, about their middle). */
function throughAll(corners: readonly Row[]): { at: Row; normal: Row } {
    const at = [0, 1, 2].map((i) => corners.reduce((sum, one) => sum + one[i], 0) / corners.length) as Row;
    const arms = corners.map((one) => minus(one, at));
    let normal: Row = [0, 0, 0];
    arms.forEach((a, i) => arms.slice(i + 1).forEach((b) => {
        const n = cross(a, b), same = dot(n, normal) < 0 ? -1 : 1;
        normal = [normal[0] + same * n[0], normal[1] + same * n[1], normal[2] + same * n[2]];
    }));
    return { at, normal: unit(normal) };
}

/** `spread` with two unknowns more for each spot, known to a deviation of `off`. */
function withPixels({ covariance, size, placeOf }: Spread, first: number, count: number, off: number): Spread {
    const n = size + 2 * count, out = new Float64Array(n * n), places = new Int32Array(first + 2 * count);
    for (let i = 0; i < size; i++) out.set(covariance.subarray(i * size, (i + 1) * size), i * n);
    for (let i = size; i < n; i++) out[i * n + i] = off * off;
    places.set(placeOf.subarray(0, first));
    for (let i = 0; i < 2 * count; i++) places[first + i] = size + i;
    return { covariance: out, size: n, placeOf: places };
}
