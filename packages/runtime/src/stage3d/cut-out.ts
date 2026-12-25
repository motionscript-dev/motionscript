import { maskFromOutline, type SubjectMask } from "@motionscript/core";
import { Stage3DError } from "./error";
import { hiddenAt, signedDistances, type StageHidden3D } from "./mask-geometry";
import { minCut } from "./min-cut";
import type { Region3D } from "./photo-view";
import { resizePicture } from "./sheet";
import type { StagePicture3D } from "./stage";

/** Closed lines of pixels; one inside another cuts a hole. */
export type Outline3D = readonly (readonly (readonly [number, number])[])[];

export interface CutOutOptions {
    /** Where something else hides the subject: there the rough line is kept. */
    hidden?: StageHidden3D;
    /** How far from the rough line the edge may be, in the picture's pixels. Default 1.1% of its longer side. */
    reach?: number;
}

export interface CutOut {
    outline: [number, number][][];
    /** How far the line went, in pixels: at the most, and on average. */
    moved: { most: number; mean: number };
    /** Stretches where it went as far as it may, longest first: the rough line needs a point nearer the edge there. */
    stopped: Region3D[];
    /** Stretches where the picture hardly tells the subject from what is behind it, or the edge is out of reach, longest first. About half of what is off lies in them. */
    unsure: Region3D[];
}

/** The longer side it is worked out at. The numbers below are for this size. */
const SIZE = 1600;
/** Half the side of the windows whose colours are compared, and how far apart they are. */
const WINDOW = 45, APART = 27;
const ROUNDS = 3;
/** What a pixel's colour may say at the most, and what being at the end of the reach says against it. */
const TELLS = 3, FAR = 3;
/** What a boundary costs a pixel of its length where colours are alike, and the least of it where they are not. */
const SMOOTH = 7, LEAST = 0.05;

/**
 * A rough outline moved to the edge of what it goes round. Every pixel within reach of the line is given to the subject or to
 * what is behind it by the cheapest cut (graph cuts as in GrabCut, Rother and others, 2004), from three things: whose colours
 * nearby its own is like, in windows along the line, each counting as much as its two sides differ (as in Video SnapCut,
 * Bai and others, 2009); that a boundary is cheap where neighbours differ more than is usual there; and how far off the line it is.
 */
export function cutOut(picture: StagePicture3D, rough: Outline3D, { hidden, reach }: CutOutOptions = {}): CutOut {
    const points = rough.flat(), long = Math.max(picture.width, picture.height), scale = Math.min(1, SIZE / long);
    const wide = Math.max(4, (reach ?? 0.011 * long) * scale);
    // Only what is near the line.
    const margin = Math.ceil(WINDOW + 2.5 * wide), side = (axis: 0 | 1, end: number) => {
        const all = points.map((p) => p[axis] * scale);
        const from = Math.max(0, Math.floor(Math.min(...all) - margin));
        return { from, size: Math.min(end, Math.ceil(Math.max(...all) + margin)) - from };
    };
    const whole = resizePicture(picture, Math.round(picture.width * scale), Math.round(picture.height * scale));
    const { from: left, size: width } = side(0, whole.width), { from: top, size: height } = side(1, whole.height);
    const rings = rough.map((ring) => ring.map(([x, y]) => [x * scale - left, y * scale - top] as const));
    const start = maskFromOutline(width, height, rings), colours = coloursOf(whole, { x: left, y: top, width, height });
    if (!start.data.includes(1)) throw new Stage3DError("The rough outline has nothing inside.", "INVALID_MASK", "Give it as closed lines of pixels, 20 to 40 points round the subject.");

    const first = signedDistances(start), from = new Float32Array(width * height), place = new Int32Array(width * height).fill(-1), band: number[] = [];
    for (let i = 0; i < from.length; i++) {
        from[i] = -first.at(i % width, Math.floor(i / width));
        if (Math.abs(from[i]) < wide) { place[i] = band.length; band.push(i); }
    }
    const behind = hiddenAt(hidden, picture, { width, height }, { x: left / scale, y: top / scale, width: width / scale, height: height / scale });
    const pinned = Uint8Array.from(band, (i) => behind?.data[i] ?? 0);
    const edges = edgesOf(colours, width, height, band, place), windows = windowsAlong(rings);
    let now = start, tells: Float32Array = new Float32Array(band.length);
    for (let round = 0; round < ROUNDS; round++) {
        const field = round === 0 ? null : signedDistances(now);
        // The rough line has some of the other side's colour next to it, the found one hardly.
        const inside = field ? (i: number) => -field.at(i % width, Math.floor(i / width)) : (i: number) => from[i];
        tells = coloursTell(colours, width, height, windows, place, band.length, inside, round === 0 ? Math.min(6, 0.35 * wide) : 2, 2.5 * wide);
        const pull = Float64Array.from(band, (i, q) => {
            const off = from[i] / wide, held = pinned[q] || Math.abs(off) > 0.93 ? Math.sign(off || 1) * 50 : 0;
            return (pinned[q] ? 0 : tells[q]) + FAR * off * Math.abs(off) + held;
        });
        const mine = minCut(pull, edges), data = Uint8Array.from(start.data);
        band.forEach((i, q) => { data[i] = mine[q]; });
        now = { width, height, data };
    }
    const outline = ringsOf(now).map((ring) => simplified(ring, 0.75).map(([x, y]): [number, number] => [tenth((x + left) / scale), tenth((y + top) / scale)]));
    if (outline.length === 0) throw new Stage3DError("Nothing is left of the subject at this outline: it is thinner than the line may move.", "INVALID_MASK", "Trace it closer up, with more points.");
    const { moved, stopped, unsure } = readOff(now, from, wide, tells, place, colours, pinned);
    const inPicture = (part: Region3D) => ({ x: Math.floor((part.x + left) / scale), y: Math.floor((part.y + top) / scale), width: Math.ceil(part.width / scale), height: Math.ceil(part.height / scale) });
    return { outline, moved: { most: moved.most / scale, mean: moved.mean / scale }, stopped: stopped.map(inPicture), unsure: unsure.map(inPicture) };
}

const tenth = (value: number) => Math.round(value * 10) / 10;

/** Per pixel its lightness and two colour differences, about as far apart as they look. */
function coloursOf({ width: whole, data }: StagePicture3D, { x: left, y: top, width, height }: Region3D): Float32Array {
    const out = new Float32Array(width * height * 3);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const from = ((top + y) * whole + left + x) * 4, to = (y * width + x) * 3, light = 0.299 * data[from] + 0.587 * data[from + 1] + 0.114 * data[from + 2];
        out[to] = light;
        out[to + 1] = (data[from + 2] - light) * 0.9;
        out[to + 2] = (data[from] - light) * 1.1;
    }
    return out;
}

const differ = (colours: Float32Array, i: number, j: number) => (colours[i * 3] - colours[j * 3]) ** 2 + (colours[i * 3 + 1] - colours[j * 3 + 1]) ** 2 + (colours[i * 3 + 2] - colours[j * 3 + 2]) ** 2;

/** Neighbours within reach, each pair at what it costs to part them: little where they differ more than is usual within 20 px. */
function edgesOf(colours: Float32Array, width: number, height: number, band: readonly number[], place: Int32Array) {
    const row = width + 1, sums = new Float64Array(row * (height + 1)), NEAR = 20;
    for (let y = 0; y < height; y++) {
        let sum = 0;
        for (let x = 0; x < width; x++) {
            const i = y * width + x;
            sum += (differ(colours, i, x + 1 < width ? i + 1 : i) + differ(colours, i, y + 1 < height ? i + width : i)) / 2;
            sums[(y + 1) * row + x + 1] = sums[y * row + x + 1] + sum;
        }
    }
    const usual = (x: number, y: number) => {
        const x0 = Math.max(0, x - NEAR), x1 = Math.min(width, x + NEAR + 1), y0 = Math.max(0, y - NEAR), y1 = Math.min(height, y + NEAR + 1);
        return Math.max(3, (3 * (sums[y1 * row + x1] - sums[y0 * row + x1] - sums[y1 * row + x0] + sums[y0 * row + x0])) / ((x1 - x0) * (y1 - y0)));
    };
    const from = new Int32Array(band.length * 4), to = new Int32Array(band.length * 4), cost = new Float32Array(band.length * 4);
    let count = 0;
    band.forEach((i, q) => {
        const x = i % width, y = Math.floor(i / width), much = usual(x, y);
        for (const [dx, dy, per] of [[1, 0, 1], [0, 1, 1], [1, 1, Math.SQRT1_2], [-1, 1, Math.SQRT1_2]]) {
            if (x + dx < 0 || x + dx >= width || y + dy >= height) continue;
            const j = i + dx + dy * width;
            if (place[j] < 0) continue;
            from[count] = q; to[count] = place[j];
            cost[count++] = SMOOTH * per * (LEAST + Math.exp(-differ(colours, i, j) / (2 * per * per * much)));
        }
    });
    return { count, from, to, cost };
}

function windowsAlong(rings: Outline3D): [number, number][] {
    return rings.flatMap((ring) => ring.flatMap(([ax, ay], i) => {
        const [bx, by] = ring[(i + 1) % ring.length], count = Math.max(1, Math.round(Math.hypot(bx - ax, by - ay) / APART));
        return Array.from({ length: count }, (_, k): [number, number] => [ax + ((bx - ax) * k) / count, ay + ((by - ay) * k) / count]);
    }));
}

/** Bins of a colour histogram: of lightness, of each difference, and how wide one is. */
const LIGHTS = 30, TINTS = 22, LIGHT = 9, TINT = 8;

/** Over the eight bins a colour lies between, what each gets of it. */
function eachBin(colours: Float32Array, i: number, visit: (bin: number, share: number) => void): void {
    const l = Math.min(LIGHTS - 1.001, colours[i * 3] / LIGHT + 0.5), hold = (v: number) => Math.max(0, Math.min(TINTS - 1.001, v / TINT + TINTS / 2 - 0.5));
    const u = hold(colours[i * 3 + 1]), v = hold(colours[i * 3 + 2]), a = Math.floor(l), b = Math.floor(u), c = Math.floor(v), p = l - a, q = u - b, r = v - c;
    for (let k = 0; k < 8; k++) visit(((a + (k & 1)) * TINTS + b + ((k >> 1) & 1)) * TINTS + c + (k >> 2), (k & 1 ? p : 1 - p) * (k & 2 ? q : 1 - q) * (k & 4 ? r : 1 - r));
}

/** Each bin with half of its two neighbours, along each of the three axes. */
function soften(bins: Float32Array): void {
    for (const [step, count] of [[1, TINTS], [TINTS, TINTS], [TINTS * TINTS, LIGHTS]]) for (let block = 0; block < bins.length; block += step * count) for (let k = 0; k < step; k++) {
        let last = 0;
        for (let i = 0; i < count; i++) {
            const at = block + k + i * step, here = bins[at];
            bins[at] = 0.25 * last + 0.5 * here + (i + 1 < count ? 0.25 * bins[at + step] : 0);
            last = here;
        }
    }
}

/** By how much each pixel within reach is more like the inside nearby (above 0) or the outside. */
function coloursTell(colours: Float32Array, width: number, height: number, windows: readonly (readonly [number, number])[], place: Int32Array, count: number, inside: (i: number) => number, least: number, most: number): Float32Array {
    const sum = new Float64Array(count), weight = new Float64Array(count), mine = new Float32Array(LIGHTS * TINTS * TINTS), theirs = new Float32Array(mine.length), half = WINDOW + most / 2.5;
    for (const [cx, cy] of windows) {
        const x0 = Math.max(0, Math.floor(cx - half)), x1 = Math.min(width - 1, Math.ceil(cx + half)), y0 = Math.max(0, Math.floor(cy - half)), y1 = Math.min(height - 1, Math.ceil(cy + half));
        let ours = 0, others = 0;
        mine.fill(0);
        theirs.fill(0);
        for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
            const i = y * width + x, deep = inside(i);
            if (Math.abs(deep) <= least || Math.abs(deep) >= most) continue;
            const bins = deep > 0 ? mine : theirs;
            if (deep > 0) ours++;
            else others++;
            eachBin(colours, i, (bin, share) => { bins[bin] += share; });
        }
        if (ours < 60 || others < 60) continue;
        soften(mine);
        soften(theirs);
        // Bhattacharyya's measure of how much the two sides have in common.
        let common = 0;
        for (let k = 0; k < mine.length; k++) if (mine[k] > 0 && theirs[k] > 0) common += Math.sqrt(mine[k] * theirs[k]);
        const apart = Math.max(0, 1 - common / Math.sqrt(ours * others));
        for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
            const i = y * width + x, q = place[i], far = ((x - cx) ** 2 + (y - cy) ** 2) / (0.6 * WINDOW) ** 2;
            if (q < 0 || far > 6) continue;
            let a = 0, b = 0;
            eachBin(colours, i, (bin, share) => { a += mine[bin] * share; b += theirs[bin] * share; });
            const near = Math.exp(-far / 2);
            sum[q] += near * apart * Math.max(-TELLS, Math.min(TELLS, Math.log((a / ours + 2e-4) / (b / others + 2e-4))));
            weight[q] += near;
        }
    }
    return Float32Array.from(sum, (value, q) => (weight[q] > 0 ? value / weight[q] : 0));
}

/** A mask as closed lines, no more than `off` pixels from its edge. */
export const linesOfMask = (mask: SubjectMask, off = 0.75): [number, number][][] => ringsOf(mask).map((ring) => simplified(ring, off));

/** Closed lines along the edges of a mask's pixels, without specks. */
function ringsOf({ width, height, data }: SubjectMask): [number, number][][] {
    const on = (x: number, y: number) => x >= 0 && y >= 0 && x < width && y < height && data[y * width + x] !== 0;
    const seen = new Uint8Array(width * height), out: [number, number][][] = [];
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        if (!on(x, y) || on(x, y - 1) || seen[y * width + x]) continue;
        const ring: [number, number][] = [];
        // The subject is to the right of the way along it.
        let px = x, py = y, dx = 1, dy = 0;
        do {
            if (dx === 1) seen[py * width + px] = 1;
            ring.push([px, py]);
            px += dx;
            py += dy;
            const ahead = (turn: 1 | -1) => on(px + (dx - turn * dy - 1) / 2, py + (dy + turn * dx - 1) / 2);
            if (!ahead(1)) [dx, dy] = [-dy, dx];
            else if (ahead(-1)) [dx, dy] = [dy, -dx];
        } while (px !== x || py !== y || dx !== 1 || dy !== 0);
        const area = ring.reduce((sum, [ax, ay], i) => { const [bx, by] = ring[(i + 1) % ring.length]; return sum + (ax * by - bx * ay) / 2; }, 0);
        // Between the middles of its steps, which takes the stairs out of it.
        if (Math.abs(area) >= 60) out.push(ring.map(([ax, ay], i) => { const [bx, by] = ring[(i + 1) % ring.length]; return [(ax + bx) / 2, (ay + by) / 2]; }));
    }
    return out;
}

/** Fewer points on the same line, none more than `off` from it (Ramer, Douglas and Peucker). */
function simplified(ring: readonly [number, number][], off: number): [number, number][] {
    const across = ring.reduce((best, [x, y], i) => (Math.hypot(x - ring[0][0], y - ring[0][1]) > Math.hypot(ring[best][0] - ring[0][0], ring[best][1] - ring[0][1]) ? i : best), 0);
    const keep = new Set([0, across]), open: [number, number][] = [[0, across], [across, ring.length]];
    for (let span = open.pop(); span; span = open.pop()) {
        const [a, b] = span, [ax, ay] = ring[a], [bx, by] = ring[b % ring.length], long = Math.hypot(bx - ax, by - ay) || 1;
        let far = off, at = -1;
        for (let i = a + 1; i < b; i++) {
            const d = Math.abs((bx - ax) * (ring[i][1] - ay) - (by - ay) * (ring[i][0] - ax)) / long;
            if (d > far) { far = d; at = i; }
        }
        if (at >= 0) { keep.add(at); open.push([a, at], [at, b]); }
    }
    return ring.filter((_, i) => keep.has(i));
}

/** How far the found line is from the rough one, where it went as far as it may, and where little speaks for it on one of its sides. */
function readOff(found: SubjectMask, rough: Float32Array, wide: number, tells: Float32Array, place: Int32Array, colours: Float32Array, pinned: Uint8Array): Omit<CutOut, "outline"> {
    const { width, height, data } = found, field = signedDistances(found), weak: number[] = [], stopped: number[] = [];
    let most = 0, total = 0, count = 0;
    for (let y = 1; y < height - 1; y++) for (let x = 1; x < width - 1; x++) {
        const i = y * width + x;
        if (!data[i] || (data[i - 1] && data[i + 1] && data[i - width] && data[i + width]) || place[i] < 0 || pinned[place[i]]) continue;
        const by = Math.abs(rough[i]), [ox, oy] = field.out(x, y);
        most = Math.max(most, by);
        total += by;
        count++;
        const at = (off: number) => Math.min(height - 1, Math.max(0, Math.round(y + oy * off))) * width + Math.min(width - 1, Math.max(0, Math.round(x + ox * off)));
        const speaks = (sign: 1 | -1) => [2, 3, 4, 5, 6].reduce((sum, off) => { const q = place[at(sign * off)]; return sum + (q < 0 ? 0 : -sign * tells[q]) / 5; }, 0);
        if (by > 0.85 * wide) stopped.push(i);
        else if (Math.min(speaks(1), speaks(-1)) < 0.2 || differ(colours, at(2), at(-2)) < 80) weak.push(i);
    }
    return { moved: { most, mean: total / Math.max(1, count) }, stopped: stretchesOf(stopped, width, height, 12), unsure: stretchesOf(weak, width, height, 25) };
}

/** Boxes round the pixels of `spots` that hang together over gaps of 6, those of `least` or more, the longest first. */
function stretchesOf(spots: readonly number[], width: number, height: number, least: number): Region3D[] {
    const open = new Set(spots), parts: { box: Region3D; count: number }[] = [], GAP = 6;
    for (const start of spots) {
        if (!open.delete(start)) continue;
        let x0 = width, x1 = 0, y0 = height, y1 = 0, count = 0;
        for (const next = [start]; next.length > 0;) {
            const i = next.pop()!, x = i % width, y = Math.floor(i / width);
            count++;
            [x0, x1, y0, y1] = [Math.min(x0, x), Math.max(x1, x), Math.min(y0, y), Math.max(y1, y)];
            for (let v = Math.max(0, y - GAP); v <= Math.min(height - 1, y + GAP); v++) for (let u = Math.max(0, x - GAP); u <= Math.min(width - 1, x + GAP); u++) if (open.delete(v * width + u)) next.push(v * width + u);
        }
        if (count >= least) parts.push({ box: { x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 }, count });
    }
    return parts.sort((a, b) => b.count - a.count).map(({ box }) => box);
}
