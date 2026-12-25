import { angleBetween, rayOf, resized, type Lens } from "./lens";
import { corrected, rounded, skinOf } from "./body";
import { bundle, type Bundled, type Spot } from "./bundle";
import { checked, findDepths, type DepthMap } from "./depths";
import { finerIn, shareIn, type Box } from "./detail";
import { depthsNear, edgePulls, fitOnce, pullsOf, squareness, type DepthFit, type FitStep, type Sized } from "./fit";
import { carve, carved, edgeDistances, hullOf, placeOf, spans, type Slab } from "./hull";
import { Stage3DError } from "../stage3d/error";
import { Loops } from "./loops";
import { finer, normalsOf, ringOf, smoothed, type Mesh } from "./mesh";
import { blurred, halved, pattern, type Plane } from "./plane";
import { seen, sightOf } from "./raster";
import { relief, type Lit, type ReliefOptions } from "./shade";
import { faired, knownAround } from "./solve";
import { carried, placed } from "./start";
import { findTracks } from "./tracks";
import { boundsOf, filled, softened, surfaceOf, volumeOf, type Volume } from "./volume";

export interface FormPhoto {
    name: string;
    lens: Lens;
    /** How light each pixel is, 0 to 255 as the picture stores it. */
    gray: Plane;
    /** The picture itself, four bytes a pixel; without it no relief is read from light and dark. */
    rgba?: Uint8Array | Uint8ClampedArray;
    inside: Plane;
    hidden: Plane | null;
}

export function sized({ lens, gray, inside, hidden }: FormPhoto, by: number, sigma: number): Sized {
    const small = halved(inside, by), k = 1 / by, flat = { ...small, data: small.data.map((v) => (v > 0.5 ? 1 : 0)) };
    const cut = hidden && halved(hidden, by);
    if (cut) for (let i = 0; i < flat.data.length; i++) if (cut.data[i] > 0) flat.data[i] = 0;
    const own = halved(gray, by);
    return { lens: { ...resized(lens, k), width: small.width, height: small.height }, inside: flat, hidden: cut, pattern: pattern(own, flat, sigma), light: blurred(own, 0.8) };
}

/** Which photos can be compared with each one: seen from near enough, best first. */
export function pairs(lenses: readonly Lens[], middle: readonly [number, number, number], most = 3): { other: number; angle: number; weight: number }[][] {
    return lenses.map((lens, v) => lenses.flatMap((o, other) => {
        if (other === v) return [];
        const angle = angleBetween(lens, o, middle);
        return angle < 2 || angle > 48 ? [] : [{ other, angle, weight: angle < 20 ? 1 : 1 - ((angle - 20) / 28) * 0.7 }];
    }).sort((a, b) => b.weight - a.weight || a.angle - b.angle).slice(0, most));
}

/** The light a picture was taken in, red, green and blue, blurred by `sigma`. */
export function litOf({ lens, rgba, inside, hidden }: FormPhoto, sigma: number, by = 1): Lit {
    const { width, height } = inside, light = Float32Array.from({ length: 256 }, (_, i) => (i <= 10 ? i / 255 / 12.92 : ((i / 255 + 0.055) / 1.055) ** 2.4));
    const of = (c: number) => { const data = new Float32Array(width * height); for (let i = 0; i < data.length; i++) data[i] = light[rgba![i * 4 + c]]; return blurred(halved({ width, height, data }, by), sigma); };
    return { lens, inside, hidden, colors: [of(0), of(1), of(2)] };
}

export interface FirstDepths { hull: Volume; maps: DepthMap[]; sure: Float32Array[]; step: number }

/** Depths with nothing to start from but the outlines. */
export function firstDepths(loops: Loops, photos: readonly Sized[], slab?: Slab): FirstDepths {
    const { middle } = placeOf(photos), hull = hullOf(photos, 200, slab), near = pairs(photos.map((p) => p.lens), middle);
    const reach = photos.map(({ lens }) => spans(hull, lens));
    const depthOf = (lens: Lens) => lens.forward.reduce((s, f, c) => s + f * (middle[c] - lens.eye[c]), 0);
    let widest = 0;
    const maps = photos.map((photo, v) => {
        const { from, to } = reach[v];
        let low = Infinity, high = 0;
        for (let i = 0; i < from.length; i++) if (photo.inside.data[i] > 0.5 && from[i] < Infinity) { low = Math.min(low, from[i]); high = Math.max(high, to[i]); }
        const d = depthOf(photo.lens), angle = near[v].length ? Math.max(...near[v].map((n) => n.angle)) : 0;
        // Half a pixel in the photo furthest off.
        const step = Math.max((0.6 * d) / photo.lens.focal / Math.sin((Math.max(angle, 5) * Math.PI) / 180), (high - low) / 220);
        widest = Math.max(widest, step);
        const base = new Float32Array(from.length).fill(low);
        for (let i = 0; i < base.length; i++) if (from[i] === Infinity) base[i] = Infinity;
        return findDepths(loops, photo, near[v].map(({ other, weight }) => ({ look: photos[other], weight })), { base, first: 0, count: Math.max(3, Math.ceil((high - low) / step) + 1), step, from, to, radius: 3, small: 0.02, large: 0.5, jump: Infinity, best: Math.ceil(near[v].length / 2) });
    });
    const sure = checked(maps, photos.map((p) => p.lens), near.map((l) => l.map((n) => n.other)), widest * 2.5);
    return { hull, maps, sure, step: widest };
}

/** Which way photos look that were all taken from about one side, so that their outlines leave open how deep the thing is; `null` for others. */
export function sideOf(lenses: readonly Lens[]): number[] | null {
    const sum = [0, 1, 2].map((c) => lenses.reduce((s, { forward }) => s + forward[c], 0)), long = Math.hypot(...sum), way = sum.map((v) => v / long);
    return lenses.every(({ forward }) => forward.reduce((s, f, c) => s + f * way[c], 0) > Math.cos((22 * Math.PI) / 180)) ? way : null;
}

/** Where a thing may be that was photographed from one side: about where its depths are, and not much deeper than wide. */
function slabOf(way: readonly number[], photos: readonly Sized[], { maps, sure }: FirstDepths): Slab {
    const { middle } = placeOf(photos), at: number[] = [];
    const across = unitOf(photos, middle) * Math.max(...photos.map(({ lens, inside: { width, data } }, v) => {
        let x0 = Infinity, x1 = 0, y0 = Infinity, y1 = 0;
        for (let i = 0; i < data.length; i++) {
            if (data[i] < 0.5) continue;
            const x = i % width, y = (i - x) / width;
            x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
            if (sure[v][i] < 0.3) continue;
            const ray = rayOf(lens, x + 0.5, y + 0.5);
            at.push(way.reduce((s, d, c) => s + d * (lens.eye[c] + ray[c] * maps[v].depth[i] - middle[c]), 0));
        }
        return Math.min(x1 - x0, y1 - y0);
    }));
    if (at.length < 100) return { way, middle, from: -0.5 * across, to: 0.5 * across };
    at.sort((a, b) => a - b);
    const part = (share: number) => at[Math.floor(share * at.length)];
    return { way, middle, from: part(0.1) - 0.35 * across, to: Math.max(part(0.95) + 0.35 * across, part(0.5) + 0.9 * across) };
}

/** How large a pixel is, in units, at `middle`. */
export function unitOf(photos: readonly { lens: Lens }[], middle: readonly number[]): number {
    return photos.reduce((s, { lens }) => s + lens.forward.reduce((d, f, c) => d + f * (middle[c] - lens.eye[c]), 0) / lens.focal, 0) / photos.length;
}

/** The same surface with vertices `cell` apart, nothing of it within itself, and nothing where an outline shows the background. */
export function renewed({ mesh, cell, soft = 0.8, photos }: { mesh: Mesh; cell: number; soft?: number; photos?: readonly Sized[] }): Mesh {
    const { min, max } = boundsOf(mesh.at), body = softened(filled(mesh, volumeOf(min, max, cell), 3), soft);
    if (photos) for (const photo of photos) carve(body, photo, edgeDistances(photo), 1.5);
    return surfaceOf(body, 0.5, 2);
}

export interface FormOptions {
    photos: readonly FormPhoto[];
    /** Places of the thing marked by hand, which hold the cameras beside what is matched. */
    marks?: readonly Spot[];
    /** A form to start with, closed or of closed parts, in the cameras' units: photos move it where they tell its place, and the rest goes along with what is around it. */
    start?: Mesh;
    /** The part to work out finer than the rest. */
    detail?: Box;
    /** Only the body. */
    body?: boolean;
    /** The cameras are exact, as those of a rendering are, and stay as given. */
    exact?: boolean;
    /** One lens took all photos. */
    shared?: boolean;
    tell?(what: string, now?: Mesh, lenses?: readonly Lens[]): void;
}

export interface Form {
    mesh: Mesh;
    lenses: Lens[];
    cameras: (Bundled & { count: number }) | null;
    /** How well two photos together tell each vertex' place, 0 to 1. */
    sure: Float64Array;
    /** Whether any two photos stand near enough to each other to be compared. */
    matched: boolean;
}

const COARSE: Omit<FitStep, "stiff" | "edge"> = { reach: 8, step: 0.5, radius: 4, small: 0.03, large: 0.4, far: 4, even: 12 };

type Tell = (what: string, now?: Mesh) => void;
const near = (list: readonly Sized[], middle: readonly [number, number, number]) => pairs(list.map((p) => p.lens), middle);
const all = (photos: readonly FormPhoto[], by: number, sigma: number) => photos.map((p) => sized(p, by, sigma));

function rounds(loops: Loops, mesh: Mesh, list: readonly Sized[], middle: readonly [number, number, number], steps: readonly FitStep[]): Mesh {
    const ring = ringOf(mesh), unit = unitOf(list, middle);
    for (const step of steps) ({ mesh } = fitOnce(loops, mesh, ring, list, near(list, middle), unit, step));
    return mesh;
}

/** The body: what the outlines and depths give, then the depths once more with what hides what known, and put together again. */
export function bodyOf(loops: Loops, list: readonly Sized[], tell: Tell): Mesh {
    const way = sideOf(list.map((p) => p.lens)), open = firstDepths(loops, list), first = way ? firstDepths(loops, list, slabOf(way, list, open)) : open;
    const { middle } = placeOf(list), unit = unitOf(list, middle), pairing = near(list, middle), others = pairing.map((l) => l.map((o) => o.other)), thick = first.hull.cell * 4;
    let skin = skinOf(corrected(rounded(list, first.maps, first.sure, first.hull), first.hull, list, first.maps, first.sure, thick));
    tell("body", skin);
    for (const reach of [16, 10]) {
        const maps = depthsNear(loops, list, pairing, list.map((p) => sightOf(skin, p.lens)), unit, { reach, step: 0.5, radius: 3, small: 0.02, large: 0.4 });
        const sure = checked(maps, list.map((p) => p.lens), others, unit * 4);
        skin = skinOf(corrected(rounded(list, maps, sure, first.hull), first.hull, list, maps, sure, thick));
        tell("body again", skin);
    }
    // What no photo sees squarely keeps its broad form only.
    const ring = ringOf(skin), square = squareness(skin, normalsOf(skin), list, unit);
    skin = { at: faired(loops, skin.at, ring, square.map((c) => 1e-4 + 2 * Math.max(0, Math.min(1, (c - 0.2) / 0.3)) ** 2), 400), index: skin.index };
    tell("faired", skin);
    skin = rounds(loops, skin, list, middle, [{ ...COARSE, stiff: 60, edge: 10 }, { ...COARSE, stiff: 30, edge: 8, reach: 5 }]);
    tell("coarse", skin);
    return skin;
}

/** A form given to start with, moved as a whole and in its large parts to where outlines and depths want it: what no photo shows goes along. */
export function moved(loops: Loops, start: Mesh, list: readonly Sized[], tell: Tell): Mesh {
    const { middle, size } = placeOf(list), unit = unitOf(list, middle), cell = Math.min(3.3 * unit, size / 90), fit = { ...COARSE, strict: true };
    start = placed(start, middle, size, 8, (mesh, normal) => {
        const points = list.map((p) => seen(mesh.at, p.lens));
        return edgePulls(mesh, normal, list, list.map((p, v) => sightOf(mesh, p.lens, points[v])), points, 24);
    });
    const from = renewed({ mesh: start, cell }), to = rounds(loops, from, list, middle, [{ ...fit, reach: 16, stiff: 400, edge: 24, far: 8 }, { ...fit, reach: 12, stiff: 150, edge: 16, far: 6 }, { ...fit, reach: 8, stiff: 60, edge: 10 }]);
    const mesh = carried(start, from, to, 1.2 * cell);
    tell("start moved", mesh);
    return mesh;
}

/** The start's own small forms taken away where photos tell the surface well enough to put theirs: a face is not to keep another one's brows. */
function cleared(loops: Loops, mesh: Mesh, list: readonly Sized[]): Mesh {
    const sure = toldOf(loops, mesh, list, 14);
    return { at: faired(loops, mesh.at, ringOf(mesh), sure.map((s) => 0.004 + 2 * (1 - Math.min(1, s)) ** 2), 200), index: mesh.index };
}

/** The cameras corrected by places of the body that several photos show; null when too few are found. */
export function camerasOf(mesh: Mesh, photos: readonly FormPhoto[], marks: readonly Spot[], shared: boolean, tell: Tell): Form["cameras"] {
    const half = all(photos, 2, 2.4), tracks = findTracks(mesh, half, { most: 1500, search: 8, unit: unitOf(half, placeOf(half).middle) });
    if (tracks.length <= 20) return null;
    const out = bundle(photos.map((p) => p.lens), [...tracks.map(({ at: place, pixels }) => ({ at: place, pixels: pixels.map((q) => q && ([q[0] * 2, q[1] * 2] as [number, number])), within: 0.8 })), ...marks], { shared });
    tell(`cameras: ${tracks.length} spots, half within ${out.before.toFixed(2)} px before, ${out.after.toFixed(2)} after; ${out.counts.join(" ")}; turned ${out.turned.map((t) => t.toFixed(2)).join(" ")}`);
    return { ...out, count: tracks.length };
}

type ShadeOptions = Omit<ReliefOptions, "unit" | "calm" | "anchor"> & { times: number; even: number; depth?: DepthFit & { edge: number } };

/** Light and dark give the form of what is small, depths and outlines that of what is large. */
function shaded(loops: Loops, mesh: Mesh, lit: readonly Lit[], list: readonly Sized[], { times, even, depth, ...options }: ShadeOptions): Mesh {
    const { middle } = placeOf(list), pairing = near(list, middle), unit = unitOf(lit, middle), ring = ringOf(mesh);
    for (let k = 0; k < times; k++) {
        const pulls = depth && pullsOf(loops, mesh, normalsOf(mesh), list, pairing, unitOf(list, middle), depth);
        mesh = relief(loops, mesh, ring, lit, { ...options, unit, calm: 0.1, anchor: pulls && { pulls: [pulls.depth, pulls.edge], share: [0.03, 0.05], far: 12 } });
        if (even) mesh = { ...mesh, at: smoothed(mesh.at, ring, even) };
    }
    return mesh;
}

/** The body's surface moved to what the photos show of it, at half their size and then at all of it. A `whole` one keeps its parts and holes as they are. */
export function surfaced(loops: Loops, mesh: Mesh, photos: readonly FormPhoto[], tell: Tell, whole = false): Mesh {
    const half = all(photos, 2, 2.4), { middle } = placeOf(half), unit = unitOf(half, middle), colored = photos.every((p) => p.rgba);
    /** Put together again from its own depths: parts come apart, and holes open, that moving it can't. */
    const again = (cell: number, step: DepthFit) => {
        if (whole) return renewed({ mesh, cell: cell * 0.9 * unit });
        const pairing = near(half, middle), maps = depthsNear(loops, half, pairing, half.map((p) => sightOf(mesh, p.lens)), unit, step);
        const { min, max } = boundsOf(mesh.at), guess = softened(filled(mesh, volumeOf(min, max, cell * unit), 2), 1), hull = carved(half, { ...guess, data: new Float32Array(guess.data.length) }, half.map(edgeDistances));
        return skinOf(corrected(guess, hull, half, maps, checked(maps, half.map((p) => p.lens), pairing.map((l) => l.map((o) => o.other)), unit * 3), unit * 14), 0.8);
    };
    const lit = colored ? photos.map((p, v) => ({ ...litOf(p, 1.5, 2), lens: half[v].lens, inside: half[v].inside, hidden: half[v].hidden })) : null;
    const shade = (times: number, depth: DepthFit) => { if (lit) mesh = shaded(loops, mesh, lit, half, { times, even: 1, broad: 60, stiff: 0.6, hold: 0.0003, most: 8, depth: { ...depth, edge: 8 } }); };
    if (whole) mesh = cleared(loops, mesh, half);
    else mesh = again(3.9, { reach: 28, step: 1, radius: 4, small: 0.02, large: 0.4 });
    mesh = rounds(loops, mesh, half, middle, [{ reach: 14, step: 1, radius: 5, small: 0.03, large: 0.4, stiff: 30, far: 8, edge: 10, even: 8 }]);
    tell("half", mesh);
    shade(2, { reach: 12, step: 0.5, radius: 5, small: 0.02, large: 0.35, strict: true });
    tell("half shaded", mesh);
    mesh = rounds(loops, mesh, half, middle, [{ reach: 12, step: 0.5, radius: 5, small: 0.02, large: 0.35, stiff: 30, far: 8, edge: 10, even: 6, strict: true }]);
    tell("half fitted", mesh);
    shade(2, { reach: 10, step: 0.5, radius: 5, small: 0.02, large: 0.35, strict: true });
    mesh = again(3.1, { reach: 8, step: 0.5, radius: 4, small: 0.015, large: 0.35 });
    tell("half again", mesh);
    mesh = rounds(loops, mesh, half, middle, [{ reach: 8, step: 0.5, radius: 5, small: 0.015, large: 0.3, stiff: 30, far: 6, edge: 8, even: 6, strict: true }]);
    shade(2, { reach: 8, step: 0.5, radius: 5, small: 0.015, large: 0.3, strict: true });
    tell("half done", mesh);
    const full = all(photos, 1, 3.6);
    mesh = renewed({ mesh, cell: 3 * unit, photos: half });
    mesh = rounds(loops, mesh, full, middle, [{ reach: 6, step: 0.5, radius: 8, small: 0.012, large: 0.3, stiff: 30, far: 4, edge: 10, even: 6, strict: true }, { reach: 3, step: 0.25, radius: 7, small: 0.012, large: 0.25, stiff: 30, far: 3, edge: 6, even: 6, strict: true }]);
    tell("full", mesh);
    return mesh;
}

/** How well two photos together tell each vertex' place, 0 to 1. */
function toldOf(loops: Loops, mesh: Mesh, list: readonly Sized[], reach = 4): Float64Array {
    const { middle } = placeOf(list), { depth: { weight } } = pullsOf(loops, mesh, normalsOf(mesh), list, near(list, middle), unitOf(list, middle), { reach, step: 0.5, radius: 5, small: 0.02, large: 0.35, edge: 0, strict: true });
    return Float64Array.from(knownAround(loops, ringOf(mesh), [], weight.map((w) => Math.min(1, w * 1.5)), 10).weight);
}

/** The surface's fine relief, from how light and dark the photos are on it. */
export function relieved(loops: Loops, mesh: Mesh, photos: readonly FormPhoto[], tell: Tell, detail?: Box): { mesh: Mesh; sure: Float64Array } {
    const half = all(photos, 2, 2.4), shade = (sigma: number, options: ShadeOptions) => { mesh = shaded(loops, mesh, photos.map((p) => litOf(p, sigma)), half, options); };
    let sure = toldOf(loops, mesh, half);
    const steps = 3;
    shade(3, { times: 2, even: 1, broad: 110, stiff: 0.6, hold: 0.0003, most: 12, told: { sure, steps }, depth: { reach: 8, step: 0.5, radius: 5, small: 0.02, large: 0.35, edge: 6, strict: true } });
    tell("broad relief", mesh);
    shade(2, { times: 2, even: 1, broad: 60, stiff: 0.3, hold: 0.0003, most: 6, told: { sure, steps }, depth: { reach: 6, step: 0.5, radius: 5, small: 0.02, large: 0.35, edge: 5, strict: true } });
    tell("relief", mesh);
    ({ mesh, also: [sure] } = finer(mesh, sure));
    mesh = { ...mesh, at: smoothed(mesh.at, ringOf(mesh), 2) };
    shade(1, { times: 3, even: 0, broad: 130, stiff: 0.25, hold: 0.004, most: 3, told: { sure, steps: steps * 4 }, depth: { reach: 3, step: 0.5, radius: 5, small: 0.02, large: 0.35, edge: 3, strict: true } });
    tell("fine relief", mesh);
    if (detail) {
        ({ mesh, also: [sure] } = finerIn(mesh, shareIn(detail, mesh.at), sure));
        const where = shareIn(detail, mesh.at), calm = smoothed(mesh.at, ringOf(mesh), 2);
        mesh = { ...mesh, at: mesh.at.map((v, i) => v + (calm[i] - v) * where[Math.floor(i / 3)]) };
        // Only what is finer than the passes before could show.
        shade(0.6, { times: 1, even: 0, broad: 40, stiff: 0.25, hold: 0.004, most: 1.5, where, told: { sure, steps: steps * 8 }, depth: { reach: 3, step: 0.5, radius: 5, small: 0.02, large: 0.35, edge: 3, strict: true } });
        tell("detail", mesh);
    }
    return { mesh, sure };
}

export async function formOf({ photos: given, marks = [], start, detail, body: only = false, exact = false, shared = true, tell: say = () => {} }: FormOptions): Promise<Form> {
    const loops = await Loops.load(), { middle, size } = placeOf(given), matched = pairs(given.map((p) => p.lens), middle).some((list) => list.length > 0);
    let photos = given;
    const tell: Tell = (what, now) => say(what, now, photos.map((p) => p.lens));
    // A quarter of the photos' size, unless the thing is small in them.
    const across = size / unitOf(given, middle), coarse = across > 600 ? 4 : across > 300 ? 2 : 1;
    const body = (from?: Mesh) => (from ? moved(loops, from, all(photos, coarse, 1.8), tell) : bodyOf(loops, all(photos, coarse, 1.8), tell));
    let mesh = body(start && renewed({ mesh: start, cell: Math.min(6 * unitOf(photos, middle), size / 160) }));
    if (detail && !shareIn(detail, mesh.at).some((v) => v === 1)) {
        const { min, max } = boundsOf(mesh.at), list = (v: readonly number[]) => v.map((n) => Number(n.toFixed(3))).join(", ");
        throw new Stage3DError("Nothing of the thing is in the box that is to be finer.", "INVALID_OPTION", `The thing reaches from ${list(min)} to ${list(max)}.`);
    }
    const done = (cameras: Form["cameras"], sure: Float64Array = new Float64Array(mesh.at.length / 3)): Form => ({ mesh, lenses: photos.map((p) => p.lens), cameras, sure, matched });
    if (only || !matched) return done(null);
    const cameras = exact ? null : camerasOf(mesh, photos, marks, shared, tell);
    if (cameras) {
        photos = photos.map((p, v) => ({ ...p, lens: cameras.lenses[v] }));
        mesh = body(start && mesh);
    }
    mesh = surfaced(loops, mesh, photos, tell, start !== undefined);
    if (!photos.every((p) => p.rgba)) return done(cameras, toldOf(loops, mesh, all(photos, 2, 2.4)));
    const { mesh: fine, sure } = relieved(loops, mesh, photos, tell, detail);
    mesh = fine;
    return done(cameras, sure);
}
