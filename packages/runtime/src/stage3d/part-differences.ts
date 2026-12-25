import type { Box3, SolidStepAt } from "@motionscript/core";
import { solveLinear } from "./mask-geometry";
import { middleOf, movedTo, NEAR, outlinesOf, partMove, wholeMove, type Moved } from "./model-moves";
import { readModel, type ModelReading, type OutlineSpot, type Owner, type SeenDifferences } from "./model-reading";
import { along, dot, seenIn, type Triple } from "./photo-view";
import type { Stage3D } from "./stage";
import { round } from "./subject";

/** One thing to change about the model, in its own terms. */
export interface PartDifference3D {
    node: string;
    /** The named part of its material, where it has one there. */
    part?: string;
    /** The step of the solid, or the edit of the sculpture, that makes the surface there. */
    step?: SolidStepAt;
    /** Where the node has several shapes or instances: the middle of the one meant. */
    one?: [number, number, number];
    /** `moved`: all of it is in the wrong place. `extra` and `missing`: it reaches too far or stops short at `at`, or with a `size`, all of it does. */
    kind: "extra" | "missing" | "moved";
    /** What the model has nothing of at `at`: a part that sticks out in the photo, or a hole that shows through it. `node` is only what is next to it. */
    lacks?: "part" | "hole";
    /** How large it is for what it should be: 1.1 is 10% too large. */
    size?: number;
    /** How far off the surface is, in the model's units, and as a share of the model's largest side. */
    distance: number;
    share: number;
    /**
     * Where on the model, and the way its surface has to go to fit, put together from every photo that shows it: what lies
     * straight ahead of one photo another has to tell. After {@link WholeDifference3D}, where there is one.
     */
    at: [number, number, number];
    by: [number, number, number];
    /** Where it shows, by its number in that photo's sheet. */
    photos: { photo: string; number: number; x: number; y: number }[];
    text: string;
}

/** What to do to all of the model at once, before any part of it: every photo asks for it. */
export interface WholeDifference3D {
    /** What to add to its place. */
    by: [number, number, number];
    /** What to multiply its size by, and its height alone, about `about`. */
    scale: number;
    height: number;
    /** Degrees to turn it about y, x and z there. */
    turn: number;
    lean: [number, number];
    /** The middle of its foot. */
    about: [number, number, number];
    text: string;
}

export interface ModelDifferences3D {
    whole: WholeDifference3D | null;
    /** What is left after {@link whole}, biggest first. */
    differences: PartDifference3D[];
}

/** One numbered patch of a photo's sheet, in the world. */
interface Patch {
    reading: ModelReading;
    owner: Owner;
    photo: PartDifference3D["photos"][number];
    kind: "extra" | "missing";
    place: Triple;
    /** Across the photo's view: where the surface has to go. */
    by: Triple;
    lacks?: "part" | "hole";
    /** Of what is too much: it stands by itself, where the subject has nothing near. */
    alone?: boolean;
    /** In the photo's pixels, of what is missing: its middle and how wide it is. */
    lump: { x: number; y: number; wide: number };
}

/**
 * What every photo says of the model: first of all of it (not where `whole` is off: a camera fitted to the model has
 * nothing to say of that), then of each part, one entry for one change however many photos show it. */
export function modelDifferences3D(stage: Stage3D, omit: readonly number[], seen: readonly SeenDifferences[], bounds: Box3, { whole: asked = true }: { whole?: boolean } = {}): ModelDifferences3D {
    const largest = Math.max(bounds.max.x - bounds.min.x, bounds.max.y - bounds.min.y, bounds.max.z - bounds.min.z);
    const read = readModel(stage, omit), readings = seen.map(read), outlines = outlinesOf(readings, largest);
    const whole = asked ? wholeMove(outlines, bounds) : null;

    const spots = new Map<string, OutlineSpot[]>();
    for (const spot of readings.flatMap((reading) => reading.spots)) spots.set(spot.owner.key, [...(spots.get(spot.owner.key) ?? []), spot]);
    const moves = new Map([...spots].map(([key, own]) => [key, partMove(outlines, own, whole)]));

    const close = NEAR * 1.5 * largest;
    const patches = new Map<string, { patch: Patch; explained: boolean }[]>();
    for (const reading of readings) for (const [i] of reading.seen.comparison.differences.entries()) {
        const patch = patchOf(reading, i, largest);
        if (!patch) continue;
        // What the whole model's move leaves of it, and then what the part's leaves.
        const after = (moved: Moved | null | undefined, from: Triple) => (moved ? movedTo(moved, from) : from);
        const first = after(whole, patch.place), room = Math.max(close, 0.35 * length(patch.by));
        // What is too much has to come inside the subject's outline, and what is missing has to be reached by the model's.
        const leftBy = (moved: Moved | null | undefined) => (patch.kind === "extra" ? Math.max(0, offBeside(patch, after(moved, first)))
            : (moved ? spots.get(patch.owner.key) ?? [] : reading.spots).reduce((least, spot) => (spot.seen === reading.seen ? Math.min(least, offFrom(patch, after(moved, after(whole, spot.place)))) : least), Infinity));
        const left = whole ? leftBy(null) : length(patch.by), moved = moves.get(patch.owner.key);
        if (whole && !patch.alone && left < room) continue;
        const own = whole ? { ...patch, place: first, by: along([0, 0, 0], unit(patch.by), Math.min(left, 2 * length(patch.by))) } : patch;
        const list = patches.get(patch.owner.key) ?? [];
        list.push({ patch: own, explained: patch.lacks === undefined && !patch.alone && Boolean(moved) && leftBy(moved) < room });
        patches.set(patch.owner.key, list);
    }

    // A part that is only too short sticks out of whatever is behind it in the other photos.
    const ends: { key: string; photo: string; from: Triple; to: Triple; near: number }[] = [];
    for (const [key, list] of patches) for (const { patch } of list) {
        if (patch.kind !== "missing") continue;
        if (atEnd(patch, spots.get(key) ?? [])) delete patch.lacks;
        else if (!patch.lacks) continue;
        ends.push({ key, photo: patch.photo.photo, from: patch.place, to: along(patch.place, patch.by, 1), near: Math.max(0.07 * largest, patch.lacks ? 0.4 * length(patch.by) : 0) });
    }
    const isEnd = (patch: Patch) => patch.kind === "missing" && !patch.lacks && ends.some((end) => end.key !== patch.owner.key && end.photo !== patch.photo.photo && passes(patch, end.from, end.to) < end.near);

    // Where a part moves to, nothing else is missing.
    const isFilled = ({ kind, photo, by, reading: { seen: { view }, scale, at } }: Patch) => {
        const depth = (place: Triple) => seenIn(view, { x: place[0], y: place[1], z: place[2] });
        const x = photo.x * scale, y = photo.y * scale, reach = 1.5 * length(by) * view.perUnit(depth(whole?.about ?? middleOf([[bounds.min.x, bounds.min.y, bounds.min.z], [bounds.max.x, bounds.max.y, bounds.max.z]]))?.depth ?? 1) * scale;
        return kind === "missing" && [0.25, 0.5, 0.75, 1].some((far) => Array.from({ length: 16 }, (_, i) => (i * Math.PI) / 8).some((a) => {
            const u = Math.round(x + reach * far * Math.cos(a)), v = Math.round(y + reach * far * Math.sin(a)), found = at(u, v), moved = found && moves.get(found.owner.key);
            if (!found || !moved || !patches.get(found.owner.key)?.some((one) => one.explained)) return false;
            const to = depth(movedTo(moved, whole ? movedTo(whole, found.place) : found.place));
            // What is seen now of it covers as much around where it goes.
            return to !== null && Math.hypot(to.x - photo.x, to.y - photo.y) * scale < 0.35 * reach + 2;
        }));
    };

    const several = seen.length > 1, entries: PartDifference3D[] = [], lacking: Patch[] = [];
    for (const [key, all] of patches) {
        const list = all.filter(({ patch, explained }) => explained || !(isEnd(patch) || isFilled(patch)));
        const own = spots.get(key)?.map(({ place }) => (whole ? movedTo(whole, place) : place)) ?? [], moved = moves.get(key);
        const done = list.filter((one) => one.explained).map((one) => one.patch), rest = list.filter((one) => !one.explained).map((one) => one.patch);
        if (moved && done.length > 0) entries.push(movedEntry(done, moved, largest, several));
        lacking.push(...rest.filter((patch) => patch.lacks));
        for (const group of grouped(rest.filter((patch) => !patch.lacks), largest)) entries.push(surfaceEntry(group, own.length > 0 ? own : [group[0].place], largest, several));
    }
    // A part that sticks out in several photos is one part, whatever it is next to in each.
    for (const group of meeting(lacking, largest)) entries.push(lackingEntry(group, largest, several));
    const differences = withoutTwice(entries.filter((entry) => entry.distance >= close), largest).sort((a, b) => b.distance - a.distance);
    return { whole: whole && wholeEntry(whole, readings, largest), differences };
}

const minus = (a: Triple, b: Triple): Triple => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const length = (v: Triple) => Math.hypot(...v);
const unit = (v: Triple): Triple => { const l = length(v) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
const clamp = (v: number, size: number) => Math.min(size - 1, Math.max(0, v));

function patchOf(reading: ModelReading, index: number, largest: number): Patch | null {
    const { seen, scale } = reading, { parts, model, wanted, view } = seen;
    const { x, y, kind, distance } = seen.comparison.differences[index];
    const px = clamp(Math.round(x * scale), parts.width), py = clamp(Math.round(y * scale), parts.height);
    const [mx, my] = kind === "extra" ? [px, py] : nearestIn(model, px, py, distance * scale) ?? [px, py];
    const [tx, ty] = kind === "extra" ? nearestIn(wanted, px, py, distance * scale) ?? [px, py] : [px, py];
    const found = reading.at(mx, my);
    if (!found) return null;
    const depth = seenIn(view, { x: found.place[0], y: found.place[1], z: found.place[2] })?.depth ?? 1, k = view.perUnit(depth) * scale;
    const by = [0, 1, 2].map((i) => (view.right[i] * (tx - mx) - view.up[i] * (ty - my)) / k) as unknown as Triple;
    const lump = lumpAt(kind === "missing" ? wanted : model, kind === "missing" ? model : wanted, px, py);
    const place = { x: lump.x / scale, y: lump.y / scale, wide: Math.sqrt(lump.area) / scale };
    const patch: Patch = { reading, owner: found.owner, photo: { photo: seen.photo, number: index + 1, x, y }, kind, place: found.place, by, lump: place };
    if (kind === "extra") return lump.closed ? { ...patch, lacks: "hole" } : lump.apart && length(by) > 0.1 * largest ? { ...patch, alone: true } : patch;
    // Longer than it is wide where it leaves the model: no surface there was only drawn too small, something sticks out.
    const thin = lump.area / (distance * scale) < 0.9 * distance * scale;
    return length(by) > 0.06 * largest && (thin || lump.apart) ? { ...patch, lacks: "part" } : patch;
}

/**
 * What `of` covers and `without` does not around a pixel: its area and middle. `apart`: it does not touch `without`.
 * `closed`, of what the subject leaves out: a hole all the way round, which the model fills.
 */
function lumpAt({ width, height, data }: { width: number; height: number; data: Uint8Array }, without: { data: Uint8Array }, x: number, y: number): { area: number; x: number; y: number; apart: boolean; closed: boolean } {
    const start = y * width + x, seen = new Uint8Array(data.length), queue = [start];
    let area = 0, sx = 0, sy = 0, touches = false, open = false;
    seen[start] = 1;
    while (queue.length > 0) {
        const i = queue.pop()!, u = i % width, v = (i - u) / width;
        area++; sx += u; sy += v;
        for (const [j, there] of [[i - 1, u > 0], [i + 1, u < width - 1], [i - width, v > 0], [i + width, v < height - 1]] as const) {
            if (!there) { open = true; continue; }
            if (seen[j]) continue;
            if (without.data[j]) { touches = true; continue; }
            // Off both: the hole goes on where the model has none, so it is one that is only too small, or no hole.
            if (!data[j]) { open = true; continue; }
            seen[j] = 1;
            queue.push(j);
        }
    }
    return { area, x: sx / area, y: sy / area, apart: !touches, closed: !open };
}

/** Patches of one part that are one change: near each other, and one move of the surface does for all. */
function grouped(patches: readonly Patch[], largest: number): Patch[][] {
    const groups: Patch[][] = [];
    for (const patch of [...patches].sort((a, b) => length(b.by) - length(a.by))) {
        const same = groups.find((group) => length(minus(group[0].place, patch.place)) < 0.2 * largest && fits([...group, patch]));
        if (same) same.push(patch); else groups.push([patch]);
    }
    return groups;
}

const fits = (group: readonly Patch[]) => { const by = together(group); return group.every((patch) => Math.abs(dot(unit(patch.by), by) - length(patch.by)) < 0.45 * length(patch.by)); };

/** The one move in space that each photo sees its own part of. Least squares, held to the shortest where the photos leave it open. */
function together(group: readonly Patch[]): Triple {
    const A = [0, 1, 2].map((i) => [0, 1, 2].map((k) => (i === k ? 0.02 * group.length : 0))), b = [0, 0, 0];
    for (const { by } of group) {
        const way = unit(by), far = length(by);
        for (let i = 0; i < 3; i++) { b[i] += way[i] * far; for (let k = 0; k < 3; k++) A[i][k] += way[i] * way[k]; }
    }
    return (solveLinear(A, b) ?? [...group[0].by]) as unknown as Triple;
}

/** Missing parts whose lines of sight pass close by each other are one. */
function meeting(patches: readonly Patch[], largest: number): Patch[][] {
    const groups: Patch[][] = [];
    for (const patch of patches) {
        const same = groups.find(([first]) => first.lacks === patch.lacks && (first.photo.photo === patch.photo.photo ? first.lump.x === patch.lump.x && first.lump.y === patch.lump.y : meets(first, patch).off < 0.08 * largest));
        if (same) same.push(patch); else groups.push([patch]);
    }
    return groups;
}

/** How far the subject's outline is from a place in the photo a patch is of, in the model's units, below 0 inside of it. */
function offBeside({ reading: { seen: { view }, scale, wanted } }: Patch, place: Triple): number {
    const at = seenIn(view, { x: place[0], y: place[1], z: place[2] });
    return at ? wanted.near(at.x * scale - 0.5, at.y * scale - 0.5) / scale / view.perUnit(at.depth) : Infinity;
}

/** How far a place is seen from the middle of a patch, in the model's units. */
function offFrom({ reading: { seen: { view } }, photo }: Patch, place: Triple): number {
    const at = seenIn(view, { x: place[0], y: place[1], z: place[2] });
    return at ? Math.hypot(at.x - photo.x, at.y - photo.y) / view.perUnit(at.depth) : Infinity;
}

/** Whether a patch goes on from the end of a long, thin part. */
function atEnd({ place, by }: Patch, spots: readonly OutlineSpot[]): boolean {
    if (spots.length < 8) return false;
    const places = spots.map((spot) => spot.place), centre = middleOf(places), out = minus(place, centre);
    const far = places.reduce((most, one) => Math.max(most, length(minus(one, centre))), 0), way = unit(out);
    const wide = places.reduce((most, one) => { const v = minus(one, centre), d = dot(v, way); return Math.max(most, Math.sqrt(Math.max(0, dot(v, v) - d * d))); }, 0);
    return length(out) > 0.65 * far && wide < 0.6 * far && dot(unit(by), way) > 0.5;
}

/** How near a patch's line of sight passes the line between two places. */
function passes(patch: Patch, from: Triple, to: Triple): number {
    const way = sight(patch), eye = patch.reading.seen.view.eye;
    return Math.min(...[0, 0.25, 0.5, 0.75, 1].map((t) => { const v = minus(along(from, minus(to, from), t), eye); return length(minus(v, along([0, 0, 0], way, dot(v, way)))); }));
}

function sight({ reading: { seen: { view } }, lump }: Patch): Triple {
    const { frame } = view, k = view.perUnit(1), x = lump.x + frame.x - frame.width / 2, y = frame.height / 2 - lump.y - frame.y;
    return unit([0, 1, 2].map((i) => view.forward[i] + (view.right[i] * x + view.up[i] * y) / k) as unknown as Triple);
}

/** How near two lines of sight pass, and the middle between them there. */
function meets(a: Patch, b: Patch): { off: number; at: Triple } {
    const [u, v] = [sight(a), sight(b)], [p, q] = [a.reading.seen.view.eye, b.reading.seen.view.eye], w = minus(p, q);
    const d = dot(u, v), lean = 1 - d * d;
    if (lean < 1e-3) return { off: Infinity, at: a.place };
    const s = (d * dot(v, w) - dot(u, w)) / lean, t = (dot(v, w) - d * dot(u, w)) / lean, x = along(p, u, s), y = along(q, v, t);
    return { off: length(minus(x, y)), at: [(x[0] + y[0]) / 2, (x[1] + y[1]) / 2, (x[2] + y[2]) / 2] };
}

/** Of one part, a patch that is only where another entry has moved it from or to says nothing new. */
function withoutTwice(entries: readonly PartDifference3D[], largest: number): PartDifference3D[] {
    const lacking = entries.filter((entry) => entry.lacks === "part");
    return entries.filter((entry) => entry.lacks !== undefined || entry.kind !== "missing" || !lacking.some((other) => length(minus(other.at, along(entry.at, entry.by, 1))) < 0.05 * largest && other.distance > entry.distance));
}

type Entry = Omit<PartDifference3D, "text" | "share">;

function named({ node, part, step, one }: Owner): Pick<PartDifference3D, "node" | "part" | "step" | "one"> {
    return { node, ...(part && { part }), ...(step && { step }), ...(one && { one: [...one] as [number, number, number] }) };
}

const told = (entry: Entry, largest: number, what: string, group: readonly Patch[], several: boolean): PartDifference3D => ({ ...entry, share: entry.distance / largest, text: `${what} (seen ${shownIn(group, several)}).` });
const list3 = (v: Triple) => [...v] as [number, number, number];

function movedEntry(group: readonly Patch[], { move, about }: Moved, largest: number, several: boolean): PartDifference3D {
    const by = move.slice(0, 3) as unknown as Triple, size = Math.exp(-move[6]), owner = group[0].owner, name = nameOf(owner);
    const base = { ...named(owner), at: list3(about), by: list3(by), photos: group.map((patch) => patch.photo) };
    if (Math.abs(size - 1) < 0.02) return told({ ...base, kind: "moved", distance: length(by) }, largest, `${name} sits ${far(length(by))} ${offBy(by)}`, group, several);
    const distance = Math.max(...group.map((patch) => length(patch.by))), aside = length(by) > NEAR * largest ? `, and its middle sits ${far(length(by))} ${offBy(by)}` : "";
    return told({ ...base, kind: size > 1 ? "extra" : "missing", size, distance }, largest, `${name} is ${percent(size)} too ${size > 1 ? "large" : "small"}${aside}`, group, several);
}

function surfaceEntry(group: readonly Patch[], outline: readonly Triple[], largest: number, several: boolean): PartDifference3D {
    const [first] = group, by = together(group), distance = length(by), at = first.place, centre = middleOf(outline);
    const half = [0, 1, 2].map((i) => Math.max(...outline.map((place) => Math.abs(place[i] - centre[i])))) as unknown as Triple;
    const out = minus(at, centre), long = Math.max(...half);
    const ends = out.some((v, i) => half[i] === long && long > 0 && Math.abs(v) > 0.7 * long && Math.abs(by[i]) > 0.7 * distance);
    const side = mainly([half[0] ? out[0] / half[0] : 0, half[1] ? out[1] / half[1] : 0, half[2] ? out[2] / half[2] : 0]).slice(0, 2).sort((a, b) => Number(b === 1) - Number(a === 1)).map((i) => SIDES[i][out[i] > 0 ? 1 : 0]).join(" ");
    const way = listed(mainly(by).map((i) => WAY[i][by[i] > 0 ? 1 : 0]));
    const what = group.every((patch) => patch.alone) ? `stands where the subject has nothing, ${far(distance)} away from it: take it out, or move it` : ends ? `ends ${far(distance)} ${offBy(by)}` : `${first.kind === "missing" ? `stops ${far(distance)} short` : `reaches ${far(distance)} too far`} at its ${side || "middle"}: take its surface ${way} there`;
    return told({ ...named(first.owner), kind: first.kind, distance, at: list3(at), by: list3(by), photos: group.map((patch) => patch.photo) }, largest, `${nameOf(first.owner)} ${what}`, group, several);
}

function lackingEntry(group: readonly Patch[], largest: number, several: boolean): PartDifference3D {
    const [first] = [...group].sort((a, b) => length(b.by) - length(a.by)), second = group.find((patch) => patch.photo.photo !== first.photo.photo), { reading, lump, owner, place } = first;
    const { view } = reading.seen, depth = seenIn(view, { x: place[0], y: place[1], z: place[2] })?.depth ?? 1;
    const at = second ? meets(first, second).at : along(view.eye, sight(first), depth / dot(sight(first), view.forward));
    const wide = lump.wide / view.perUnit(depth), distance = length(first.by), where = `[${at.map((v) => round(v, 2)).join(", ")}]`;
    const loose = second ? "" : "; how deep it is one photo cannot tell";
    const what = first.lacks === "hole"
        ? `${nameOf(owner)} has no hole where the subject has one, about ${far(wide)} across, at ${where}${loose}`
        : `Nothing of the model is at ${where}, where the subject sticks out ${far(distance)} past ${nameOf(owner)}: a part is missing there, or one that should reach it is too short${loose}`;
    return told({ ...named(owner), kind: first.kind, lacks: first.lacks, distance: first.lacks === "hole" ? wide : distance, at: list3(at), by: first.lacks === "hole" ? [0, 0, 0] : list3(together(group)), photos: group.map((patch) => patch.photo) }, largest, what, group, several);
}

function wholeEntry({ move, about }: Moved, readings: readonly ModelReading[], largest: number): WholeDifference3D {
    const [dx, dy, dz, turn, tip, roll, size, tall] = move, by: Triple = [dx, dy, dz], degrees = (v: number) => (v * 180) / Math.PI;
    const off = [
        Math.abs(size) > 0.01 && `is ${percent(Math.exp(-size))} too ${size < 0 ? "large" : "small"}`,
        Math.abs(tall) > 0.01 && `is ${percent(Math.exp(-tall))} too ${tall < 0 ? "tall" : "short"}`,
        Math.abs(turn) > 0.01 && `is turned ${round(degrees(Math.abs(turn)), 1)}° too far, its front toward ${turn < 0 ? "+x" : "-x"}`,
        Math.hypot(tip, roll) > 0.01 && `leans ${round(degrees(Math.hypot(tip, roll)), 1)}° too far ${listed(mainly([roll, 0, -tip]).map((i) => WAY[i][([roll, 0, -tip][i]) > 0 ? 1 : 0]))}`,
        length(by) > NEAR * largest && `sits ${far(length(by))} ${offBy(by)}`,
    ].filter(Boolean) as string[];
    const loose = Math.max(...readings.map(({ seen }) => seen.trusted ?? 0)), angle = degrees(Math.max(Math.abs(turn), Math.hypot(tip, roll)));
    const doubt = angle > 0.6 && loose > angle ? ` The cameras may all be off by ${round(loose, 0)}° together, so it can be theirs: say what stands on the ground before you turn the model.` : "";
    const one = readings.length === 1 ? " One photo cannot tell that from a camera that is as far off." : "";
    return {
        by: list3(by), scale: Math.exp(size), height: Math.exp(tall), turn: degrees(turn), lean: [degrees(tip), degrees(roll)], about: list3(about),
        text: `The whole model ${listed(off)}${readings.length > 1 ? ", in every photo alike" : ""}. Put that right first.${doubt}${one}`,
    };
}

const far = (v: number) => String(round(v, v < 0.1 ? 4 : 3));
const percent = (ratio: number) => `${round(Math.abs(ratio - 1) * 100, 0)}%`;

/** The pixel of `mask` nearest to one that is `off` or so away from it. */
function nearestIn({ width, height, data }: { width: number; height: number; data: Uint8Array }, x: number, y: number, off: number): [number, number] | null {
    const reach = Math.ceil(off) + 2;
    let best: [number, number] | null = null, least = Infinity;
    for (let v = Math.max(0, y - reach); v <= Math.min(height - 1, y + reach); v++) {
        for (let u = Math.max(0, x - reach); u <= Math.min(width - 1, x + reach); u++) {
            const d = (u - x) ** 2 + (v - y) ** 2;
            if (data[v * width + u] && d < least) { least = d; best = [u, v]; }
        }
    }
    return best;
}

/** `"kettle", step "spout"`, or `"cat", edit 3 "left ear" (sphere)`. */
function nameOf({ node, part, step, one }: Owner): string {
    const words = [`"${node}"${one ? ` (the one at ${one.map((v) => round(v, 2)).join(", ")})` : ""}`];
    if (step?.edit !== undefined) words.push(`${step.step && step.step !== node ? `"${step.step}", ` : ""}edit ${step.edit + 1}${step.name ? ` "${step.name}"` : ""} (${step.op})`);
    else if (step?.step) words.push(`step "${step.step}" (${step.op})`);
    else if (step) words.push(step.op);
    if (part) words.push(`part "${part}"`);
    return words.join(", ");
}

/** By axis: what it is called where it is less, and where it is more. */
const SIDES = [["left", "right"], ["bottom", "top"], ["back", "front"]] as const;
const TOO = [["too far left (-x)", "too far right (+x)"], ["too low", "too high"], ["too far back (-z)", "too far forward (+z)"]] as const;
const WAY = [["left (-x)", "right (+x)"], ["down", "up"], ["back (-z)", "forward (+z)"]] as const;

/** Axes `v` mostly goes along, the most first. */
const mainly = (v: Triple) => [0, 1, 2].filter((i) => Math.abs(v[i]) > 0.5 * Math.max(...v.map(Math.abs))).sort((a, b) => Math.abs(v[b]) - Math.abs(v[a]));
/** What is wrong with where it is, of the way it has to go. */
const offBy = (by: Triple) => listed(mainly(by).map((i) => TOO[i][by[i] > 0 ? 0 : 1]));

const listed = (words: readonly string[]) => (words.length < 3 ? words.join(" and ") : `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`);

function shownIn(group: readonly Patch[], several: boolean): string {
    return listed([...new Set(group.map(({ photo }) => photo.photo))].map((photo) => `at ${listed(group.filter((patch) => patch.photo.photo === photo).map((patch) => String(patch.photo.number)))}${several ? ` in "${photo}"` : ""}`));
}
