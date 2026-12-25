import { WRAP_TILE } from "@motionscript/core";
import type { StagePicture3D } from "../stage3d/stage";
import { bestSquare, evenGrain, moreOf, type Grain } from "./grain";
import { facesOf, layOut, mapOf, type TileFaces, type WrapLayout } from "./layout";
import { findLight, middleOf, type FoundLight, type LightSample } from "./light";
import { PhotoLook, toSrgb, type WrapPhoto } from "./look";
import { eachPixel, faceNormal } from "./raster";
import { neighboursOf, smooth, surfaceOf, timesFor, type Neighbours, type WrapPiece, type WrapSurface } from "./surface";

export interface WrapOptions {
    pieces: readonly WrapPiece[];
    photos: readonly WrapPhoto[];
    /** The longest side of the colour picture. Default 4096, or less where the photos show no more. */
    size?: number;
    /** How much of the light the photos were taken in is taken out of them, 0 to 1. Default 1 where the form explains it, less where it hardly does, and none where it does not. */
    light?: number;
}

export interface WrapPicture {
    color: StagePicture3D;
    /** How much of each pixel is from a photo, 0 to 255. */
    seen: Uint8Array;
}

export interface WrapPart {
    piece: string;
    /** `""` for what has no name. */
    part: string;
    area: number;
    /** The share of it no photo shows. */
    unseen: number;
}

/** Of what several photos show, the share they show very differently: something stands before the model in one, or its form is off there. */
export interface Dispute {
    share: number;
    /** The parts most of it is on, the first the most. */
    on: string[];
}

export interface Wrap {
    /** What `Mat.wrapped` takes, for all pieces without places of their own in a picture. */
    tiled: (WrapPicture & { map: StagePicture3D }) | null;
    /** Of each piece that has them, a picture to those, or one to each of its `sheets`: rows from the top, as a GLB file's `uv` counts. */
    flat: ReadonlyMap<number, readonly WrapPicture[]>;
    /** World units to a pixel of the largest of them, and to one of the photo that looks closest. */
    texel: number;
    finest: number;
    /** The share of the surface no photo shows, which was filled in, and the share that is seen at too much of a slant to tell its grain. */
    unseen: number;
    slanted: number;
    parts: WrapPart[];
    /** By photo: what it was multiplied by to agree with the others, red, green and blue. */
    gains: { photo: string; gain: [number, number, number] }[];
    light: (Pick<FoundLight, "uneven" | "explained" | "error"> & { taken: number; each: boolean }) | null;
    disputed: Dispute;
    /** The same where one is only darker: a shadow. */
    shaded: Dispute;
    /** The way to look from to see most of what no photo shows. */
    blind: [number, number, number];
    /** Parts with no piece well enough seen to take their grain from: what no photo shows of them is plain. */
    plain: string[];
}

const { size: TILE } = WRAP_TILE;
const step = (from: number, to: number, x: number) => { const t = Math.min(1, Math.max(0, (x - from) / (to - from))); return t * t * (3 - 2 * t); };
/** A nook this dim is left as dark as it is beyond that: no light of a scene finds its way there either. */
const DIMMEST = 0.25;
/** As surely seen as that counts as not seen at all, and as seen: of the colour, and of the grain, which a slant smears long before. */
const SEEN = [0.02, 0.1] as const, SHARP = [0.04, 0.2] as const;

/** Everything known by vertex, and what a place of the surface then looks like. */
class Painter {
    readonly soft: Float32Array;
    /** How straight and how large each photo sees a vertex, good for its colour and good for its grain. */
    readonly angle: Float32Array;
    readonly fine: Float32Array;
    readonly count: number;
    /** What the light is divided out by, by photo and vertex. */
    even: (Float32Array | null)[];
    gains: [number, number, number][];
    /** By kind, the logarithm of how bright its lightest spots are: what comes out lighter was in more light than was found, as where a nook is not as deep as in the model. */
    lightest: number[] | null = null;
    /** By vertex and photo, what is added to the logarithms of its red, green and blue for it to run into the others without an edge. */
    level: Float32Array | null = null;
    private readonly one = new Float64Array(6);
    private readonly sure: Float64Array;
    private readonly crisp: Float64Array;
    private readonly found: Float64Array;
    private readonly keep: Float64Array;

    constructor(readonly surface: WrapSurface, readonly near: Neighbours, readonly looks: readonly PhotoLook[]) {
        const { at, normal } = surface, vertices = at.length / 3, n = (this.count = looks.length);
        const soft = smooth(normal, 3, near, timesFor(surface, near, surface.size / 80));
        for (let v = 0; v < soft.length; v += 3) { const l = Math.hypot(soft[v], soft[v + 1], soft[v + 2]) || 1; soft[v] /= l; soft[v + 1] /= l; soft[v + 2] /= l; }
        this.soft = soft;
        const angle = new Float32Array(vertices * n), fine = new Float32Array(vertices * n), way = new Float64Array(3);
        for (let v = 0; v < vertices; v++) {
            let most = 0;
            for (let i = 0; i < n; i++) {
                const large = looks[i].toward(at[v * 3], at[v * 3 + 1], at[v * 3 + 2], way), c = soft[v * 3] * way[0] + soft[v * 3 + 1] * way[1] + soft[v * 3 + 2] * way[2];
                angle[v * n + i] = c > 0 ? step(0.08, 0.4, c) * c * large : 0;
                fine[v * n + i] = c > 0 ? step(0.2, 0.55, c) * c * large : 0;
                most = Math.max(most, large);
            }
            for (let i = 0; i < n; i++) { angle[v * n + i] /= most || 1; fine[v * n + i] /= most || 1; }
        }
        const times = timesFor(surface, near, surface.size / 95);
        this.angle = smooth(angle, n, near, times);
        this.fine = smooth(fine, n, near, times);
        this.even = looks.map(() => null);
        this.gains = looks.map(() => [1, 1, 1]);
        this.sure = new Float64Array(n);
        this.crisp = new Float64Array(n);
        this.found = new Float64Array(n * 6);
        this.keep = new Float64Array(n);
    }

    /** What the photos show in triangle `t`, at the given shares of its corners. Answers how surely, and puts the logarithms of its soft colour and of its grain into `out`, and how surely it shows that. */
    see(t: number, b: number, c: number, out: Float64Array): number {
        const { surface: { at, index, kind }, looks, count: n, sure, crisp, found, one, angle, fine } = this, a = 1 - b - c;
        const i0 = index[t * 3], i1 = index[t * 3 + 1], i2 = index[t * 3 + 2];
        const x = at[i0 * 3] * a + at[i1 * 3] * b + at[i2 * 3] * c, y = at[i0 * 3 + 1] * a + at[i1 * 3 + 1] * b + at[i2 * 3 + 1] * c, z = at[i0 * 3 + 2] * a + at[i1 * 3 + 2] * b + at[i2 * 3 + 2] * c;
        let most = 0, soft = 0, sharp = 0, finest = 0, seen = 0;
        for (let i = 0; i < n; i++) {
            const good = angle[i0 * n + i] * a + angle[i1 * n + i] * b + angle[i2 * n + i] * c;
            const shown = good > 0.004 ? looks[i].see(x, y, z, kind[t], one) : 0;
            sure[i] = good * shown;
            if (shown <= 0) { sure[i] = 0; continue; }
            crisp[i] = (fine[i0 * n + i] * a + fine[i1 * n + i] * b + fine[i2 * n + i] * c) * shown;
            const even = this.even[i], gain = this.gains[i];
            const light = even ? this.within(even[i0] * a + even[i1] * b + even[i2] * c, gain, kind[t]) : 0;
            const level = this.level, l0 = (i0 * n + i) * 3, l1 = (i1 * n + i) * 3, l2 = (i2 * n + i) * 3;
            for (let k = 0; k < 3; k++) {
                found[i * 6 + k] = Math.log(one[k] * gain[k]) - light + (level ? level[l0 + k] * a + level[l1 + k] * b + level[l2 + k] * c : 0);
                found[i * 6 + 3 + k] = one[3 + k];
            }
            seen++;
        }
        if (seen > 2) this.outvote();
        for (let i = 0; i < n; i++) {
            if (sure[i] === 0) continue;
            most = Math.max(most, sure[i]);
            soft += sure[i] ** 2;
            finest = Math.max(finest, crisp[i]);
            sharp += crisp[i] ** 5;
        }
        out.fill(0, 0, 7);
        if (most <= 0) return 0;
        for (let i = 0; i < n; i++) {
            if (sure[i] === 0) continue;
            const w = sure[i] ** 2 / soft, h = sharp > 0 ? crisp[i] ** 5 / sharp : 0;
            for (let k = 0; k < 3; k++) { out[k] += found[i * 6 + k] * w; out[3 + k] += found[i * 6 + 3 + k] * h; }
        }
        out[6] = finest;
        return most;
    }

    /** What photo `i` shows at a vertex, as {@link see} counts it: puts the logarithms of its soft colour into `out`, and answers how surely it shows it. */
    at(v: number, i: number, kind: number, out: Float32Array, to: number): number {
        const { surface: { at }, looks, count, one, angle, gains } = this, good = angle[v * count + i];
        const shown = good > 0.004 ? looks[i].see(at[v * 3], at[v * 3 + 1], at[v * 3 + 2], kind, one) : 0;
        if (shown > 0) {
            const even = this.even[i], light = even ? this.within(even[v], gains[i], kind) : 0;
            for (let k = 0; k < 3; k++) out[to + k] = Math.log(one[k] * gains[i][k]) - light;
        }
        return good * shown;
    }

    /** `light`, or as much of a dim one as leaves what was just seen no lighter than its kind is. */
    private within(light: number, gain: readonly number[], kind: number): number {
        const { one, lightest } = this;
        if (!lightest || light >= 0) return light;
        return Math.min(0, Math.max(light, Math.log(0.2126 * one[0] * gain[0] + 0.7152 * one[1] * gain[1] + 0.0722 * one[2] * gain[2]) - lightest[kind]));
    }

    /** Of three and more that see a place, one that shows something else there has something standing before it. */
    private outvote(): void {
        const { count, sure, crisp, found, keep } = this;
        let all = 0, square = 0;
        for (let i = 0; i < count; i++) { all += sure[i]; square += sure[i] ** 2; }
        // Fades in with the third, or its edge would show.
        const third = Math.min(1, (all * all) / square - 2);
        if (!(third > 0)) return;
        keep.fill(1);
        for (let round = 0; round < 4; round++) {
            let whole = 0;
            const middle = [0, 0, 0];
            for (let i = 0; i < count; i++) if (sure[i] > 0) { const w = sure[i] * keep[i]; whole += w; for (let k = 0; k < 3; k++) middle[k] += found[i * 6 + k] * w; }
            for (let i = 0; i < count; i++) {
                if (!(sure[i] > 0)) continue;
                let off = 0;
                for (let k = 0; k < 3; k++) off = Math.max(off, Math.abs(found[i * 6 + k] - middle[k] / whole));
                keep[i] = 1 / (1 + (off / 0.3) ** 4);
            }
        }
        for (let i = 0; i < count; i++) {
            const by = 1 + (keep[i] - 1) * third;
            sure[i] *= by;
            crisp[i] *= by;
        }
    }
}

export function wrapPhotos({ pieces, photos, size, light }: WrapOptions): Wrap {
    const surface = surfaceOf(pieces), near = neighboursOf(surface), looks = photos.map((photo) => new PhotoLook(surface, photo));
    const painter = new Painter(surface, near, looks), one = new Float64Array(7);
    const { index, kind, takes, kinds, at } = surface, triangles = kind.length;

    // Each photo by itself at the middle of the triangles, as far as they are needed.
    const area = new Float32Array(triangles);
    let whole = 0;
    for (let t = 0; t < triangles; t++) if (takes[t]) whole += area[t] = Math.hypot(...faceNormal(at, index[t * 3], index[t * 3 + 1], index[t * 3 + 2])) / 2;
    const views = spots(area, 6000, whole).map((t) => looks.map((look, i) => {
        const v = [index[t * 3], index[t * 3 + 1], index[t * 3 + 2]], p = [0, 1, 2].map((k) => (at[v[0] * 3 + k] + at[v[1] * 3 + k] + at[v[2] * 3 + k]) / 3);
        const weight = look.see(p[0], p[1], p[2], kind[t], one) * painter.angle[v[0] * looks.length + i];
        return { vertex: v[0], kind: kind[t], weight, colour: [one[0], one[1], one[2]] as [number, number, number] };
    }));
    painter.gains = evened(views);
    const found = light === 0 ? null : lightOf(surface, painter, views, kinds.length), taken = found ? light ?? step(0.2, 0.45, found.explained) : 0;
    if (found && taken > 0) {
        painter.even = looks.map((_, i) => found.falls[found.each ? i : 0].map((v) => Math.log(Math.max(v, DIMMEST)) * taken));
        // Each light was put right by itself, so only the tints are left to even out.
        if (found.each) painter.gains = painter.gains.map((gain) => { const all = 0.2126 * gain[0] + 0.7152 * gain[1] + 0.0722 * gain[2]; return [gain[0] / all, gain[1] / all, gain[2] / all]; });
        painter.lightest = lightestOf(views, painter, kinds.length);
    }

    painter.level = levelled(painter);
    const { disputed, shaded } = disputesOf(views, painter, (k) => kinds[k].part || pieces[kinds[k].piece].name), below = lowerColours(painter, area);
    const finest = Math.min(...looks.map((look, i) => finestOf(look, surface, painter, i)));
    const longest = Math.min(8192, Math.max(256, Math.round((size ?? 4096) / TILE) * TILE));
    const fits = pieces.flatMap((piece, p) => (piece.uv && piece.take !== null ? (piece.sheets ?? [0]).map((_, on) => flatFit(surface, p, on, piece.sheets !== undefined)) : [])).filter((fit) => fit !== null), held = new Set(fits.map((fit) => fit.piece));
    // What has a picture of its own takes no room in the common one.
    const rest: WrapSurface = held.size === 0 ? surface : { ...surface, takes: takes.map((take, t) => (held.has(kinds[kind[t]].piece) ? 0 : take)) };
    const left = area.reduce((sum, a, t) => (rest.takes[t] ? sum + a : sum), 0);
    const layout = left > 0 ? bestLayout(rest, left, finest, (longest / TILE) ** 2) : null;
    const sizes = fits.map((fit) => Math.min(longest, Math.max(256, 2 ** Math.ceil(Math.log2(fit.span / finest - 1e-3))))), texels = fits.map((fit, i) => fit.span / sizes[i]);
    const texel = Math.max(...(layout ? [layout.texel] : []), ...texels);
    const colour = colourer(painter, texel, grainsOf(painter, texel, kinds.length), below), flat = new Map<number, WrapPicture[]>();
    fits.forEach((fit, i) => flat.set(fit.piece, [...(flat.get(fit.piece) ?? []), paintFlat(surface, fit, sizes[i], colour)]));

    let tiled: Wrap["tiled"] = null;
    if (layout) {
        const perRow = Math.min(longest / TILE, Math.max(4, Math.ceil(Math.sqrt(layout.tiles.length))));
        tiled = { ...paint(rest, layout, perRow, colour), map: mapOf(layout, pieces.length, perRow) };
    }

    const parts = kinds.flatMap(({ piece, part }, k): (WrapPart & { kind: number })[] => (takes[kind.indexOf(k)] ? [{ piece: pieces[piece].name, part, area: 0, unseen: 0, kind: k }] : []));
    const of = new Map(parts.map((part) => [part.kind, part]));
    let missing = 0, slanted = 0;
    const sides = Array.from({ length: 48 }, (_, i): [number, number, number] => { const a = ((i % 24) * Math.PI) / 12, e = i < 24 ? 0.1 : 0.45; return [Math.sin(a) * Math.cos(e), Math.sin(e), Math.cos(a) * Math.cos(e)]; }), blind = sides.map(() => 0);
    for (let t = 0; t < triangles; t++) {
        if (!takes[t]) continue;
        const part = of.get(kind[t])!, no = area[t] * (1 - step(...SEEN, painter.see(t, 1 / 3, 1 / 3, one)));
        slanted += Math.max(0, area[t] * (1 - step(...SHARP, one[6])) - no);
        part.area += area[t];
        part.unseen += no;
        missing += no;
        const n = faceNormal(at, index[t * 3], index[t * 3 + 1], index[t * 3 + 2]), share = no / (2 * area[t] || 1);
        sides.forEach((d, i) => { blind[i] += share * Math.max(0, d[0] * n[0] + d[1] * n[1] + d[2] * n[2]); });
    }
    return {
        tiled, flat, texel, finest, unseen: missing / whole, slanted: slanted / whole,
        parts: parts.map(({ kind: _, ...part }) => ({ ...part, unseen: part.unseen / (part.area || 1) })),
        blind: sides[blind.indexOf(Math.max(...blind))],
        gains: photos.map(({ name }, i) => ({ photo: name, gain: painter.gains[i] })),
        light: found && { taken, uneven: found.uneven, explained: found.explained, error: found.error, each: found.each },
        disputed, shaded,
        plain: parts.filter((part) => !colour.grains.has(part.kind) && part.unseen > 0.02 * part.area).map(({ piece, part }) => part || piece),
    };
}

/** Triangles spread evenly over the surface. */
function spots(area: Float32Array, count: number, whole: number): number[] {
    const out: number[] = [], every = whole / count;
    let sum = every / 2;
    for (let t = 0; t < area.length; t++) {
        sum += area[t];
        if (sum >= every) { out.push(t); sum %= every; }
    }
    return out;
}

type Views = { vertex: number; kind: number; weight: number; colour: [number, number, number] }[][];

/** What to multiply each photo by so that a place two of them show has one colour. */
function evened(views: Views): [number, number, number][] {
    const n = views[0]?.length ?? 0, gains = Array.from({ length: n }, (): [number, number, number] => [1, 1, 1]);
    for (let c = 0; c < 3; c++) {
        const pairs: { i: number; j: number; off: number; weight: number }[] = [];
        for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
            const both = views.filter((view) => view[i].weight > 0.15 && view[j].weight > 0.15), offs = both.map((view) => Math.log(view[j].colour[c] / view[i].colour[c]));
            // Shine comes on top, and differs from photo to photo: it hardly shows on what is light, and on what is dark it is most of it.
            const off = middleOf(offs, both.map((view) => Math.min(view[i].colour[c], view[j].colour[c]) ** 2));
            // Where they do not even agree by how much they differ, something stands before one of them.
            if (offs.length > 12) pairs.push({ i, j, off, weight: Math.min(1, offs.length / 200) / (1 + (middleOf(offs.map((v) => Math.abs(v - off))) / 0.12) ** 2) });
        }
        const g = new Float64Array(n);
        for (let round = 0; round < 200; round++) for (let i = 0; i < n; i++) {
            // Each a little held where it is, so that photos nothing connects stay.
            let sum = 0, all = 0.05;
            for (const pair of pairs) {
                if (pair.i === i) { sum += pair.weight * (g[pair.j] + pair.off); all += pair.weight; }
                if (pair.j === i) { sum += pair.weight * (g[pair.i] - pair.off); all += pair.weight; }
            }
            g[i] = sum / all;
        }
        gains.forEach((gain, i) => { gain[c] = Math.exp(Math.min(0.7, Math.max(-0.7, g[i]))); });
    }
    return gains;
}

/** So much darker, as logarithms, is a shadow at most; what is darker is a dark thing. */
const DEEPEST = 1.7;
/** So much the shine of a painted thing adds, linear. */
const SHINE = 0.05;

/** Where photos show one spot very differently, and where one is only darker there. */
function disputesOf(views: Views, { gains, even }: Painter, nameOf: (kind: number) => string): { disputed: Dispute; shaded: Dispute } {
    const things = new Map<string, number>(), shades = new Map<string, number>();
    let all = 0;
    for (const view of views) {
        const seen = view.flatMap(({ weight, colour, vertex }, i) => (weight > 0.12 ? [colour.map((v, k) => Math.log(v * gains[i][k]) - (even[i]?.[vertex] ?? 0))] : []));
        if (seen.length < 2) continue;
        all++;
        const light = (of: number[]) => (of[0] + of[1] + of[2]) / 3, [dark, bright] = [seen.reduce((a, b) => (light(b) < light(a) ? b : a)), seen.reduce((a, b) => (light(b) > light(a) ? b : a))];
        // On what is dark a little shine is a large share, and it moves with the lens.
        const off = bright.map((v, k) => Math.log((Math.exp(v) + SHINE) / (Math.exp(dark[k]) + SHINE))), by = light(off), hue = Math.max(...off) - Math.min(...off);
        if (Math.max(by, hue) < 0.6) continue;
        // The sky still lights a shadow, so it is a little bluer than what the sun is on.
        const list = by < DEEPEST && hue < by * 0.4 ? shades : things, name = nameOf(view[0].kind);
        list.set(name, (list.get(name) ?? 0) + 1);
    }
    const dispute = (list: Map<string, number>): Dispute => {
        const sum = [...list.values()].reduce((a, b) => a + b, 0);
        return { share: all > 0 ? sum / all : 0, on: [...list].filter(([, n]) => n > sum * 0.15).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([name]) => name) };
    };
    return { disputed: dispute(things), shaded: dispute(shades) };
}

/**
 * What to add to each photo's soft colour, vertex by vertex, so that it meets the others where they see the same, and
 * keeps to that where they do not: a photo that goes on where another has something in front would show its edge. The
 * further from where two meet, the less is added.
 */
function levelled(painter: Painter): Float32Array | null {
    const { surface: { at, index, kind, takes, size }, near, count: n } = painter, vertices = at.length / 3;
    if (n < 2) return null;
    const kindAt = new Int32Array(vertices).fill(-1), offs = Array.from({ length: n }, () => new Float32Array(vertices * 3)), sure = Array.from({ length: n }, () => new Float32Array(vertices));
    for (let i = 0; i < index.length; i++) if (takes[Math.floor(i / 3)]) kindAt[near.same[index[i]]] = kind[Math.floor(i / 3)];
    const seen = new Float32Array(n * 3), weight = new Float64Array(n);
    for (const v of near.own) {
        if (kindAt[v] < 0) continue;
        let all = 0, most = 0;
        for (let i = 0; i < n; i++) { weight[i] = painter.at(v, i, kindAt[v], seen, i * 3) ** 2; all += weight[i]; most = Math.max(most, weight[i]); }
        if (all - most < 1e-4) continue;
        for (let i = 0; i < n; i++) {
            if (!(weight[i] > 0)) continue;
            let far = 0;
            for (let k = 0; k < 3; k++) {
                let middle = 0;
                for (let j = 0; j < n; j++) if (weight[j] > 0) middle += (seen[j * 3 + k] * weight[j]) / all;
                offs[i][v * 3 + k] = middle - seen[i * 3 + k];
                far = Math.max(far, Math.abs(offs[i][v * 3 + k]));
            }
            // What stands before one of them is no difference in brightness.
            sure[i][v] = Math.min(1, Math.sqrt(weight[i]) * 10) * Math.min(1, Math.sqrt(all - weight[i]) * 10) / (1 + (far / 0.45) ** 6);
        }
    }
    const out = new Float32Array(vertices * n * 3), fade = Math.exp(-(size / 160) / (size * FAR));
    offs.forEach((off, i) => {
        const known = sure[i], level = new Float32Array(vertices * 3), done = new Uint8Array(vertices), order: number[] = [];
        let front: number[] = [];
        for (const v of near.own) if (known[v] > 0.02) { for (let k = 0; k < 3; k++) level[v * 3 + k] = off[v * 3 + k]; done[v] = 1; front.push(v); order.push(v); }
        while (front.length > 0) {
            const next: number[] = [];
            for (const v of front) for (let e = near.start[v]; e < near.start[v + 1]; e++) {
                const w = near.list[e];
                if (done[w]) continue;
                done[w] = 1;
                for (let k = 0; k < 3; k++) level[w * 3 + k] = level[v * 3 + k] * fade;
                next.push(w);
            }
            order.push(...next);
            front = next;
        }
        for (let round = 0; round < 40; round++) for (const v of round % 2 ? order : [...order].reverse()) {
            const a = near.start[v], b = near.start[v + 1], hold = known[v] * 0.3;
            if (b === a) continue;
            for (let k = 0; k < 3; k++) {
                let sum = 0;
                for (let e = a; e < b; e++) sum += level[near.list[e] * 3 + k];
                level[v * 3 + k] = ((sum / (b - a)) * HELD + off[v * 3 + k] * hold) / (1 + hold);
            }
        }
        for (let v = 0; v < vertices; v++) for (let k = 0; k < 3; k++) out[(v * n + i) * 3 + k] = level[near.same[v] * 3 + k];
    });
    return out;
}
/** As far, as a share of the model, a photo keeps to what it was made to meet. */
const FAR = 0.15;
const HELD = 0.998;

function lightestOf(views: Views, { gains, even }: Painter, kinds: number): number[] {
    const all: number[][] = Array.from({ length: kinds }, () => []);
    for (const view of views) view.forEach(({ vertex, kind, weight, colour }, i) => {
        // Out of a nook comes what is too light.
        const light = even[i]?.[vertex] ?? 0;
        if (weight > 0.12 && light > -0.5) all[kind].push(Math.log(0.2126 * colour[0] * gains[i][0] + 0.7152 * colour[1] * gains[i][1] + 0.0722 * colour[2] * gains[i][2]) - light);
    });
    return all.map((of) => (of.length < 8 ? Infinity : of.sort((a, b) => a - b)[Math.floor(of.length * 0.95)]));
}

/** One light for all photos, or one for each where the thing was turned before the camera and not the camera walked around it. */
function lightOf(surface: WrapSurface, painter: Painter, views: Views, kinds: number): (FoundLight & { each: boolean }) | null {
    const samples = (each: boolean): LightSample[] => views.flatMap((view) => view.flatMap(({ vertex, kind, weight, colour }, i) => (weight < 0.12 ? [] : [{
        vertex, kind, weight, under: each ? i : 0, bright: [0.2126, 0.7152, 0.0722].reduce((sum, w, c) => sum + w * colour[c] * (each ? 1 : painter.gains[i][c]), 0),
    }])));
    const together = findLight(surface, painter.soft, samples(false), kinds);
    if (!together || painter.count < 2) return together && { ...together, each: false };
    // One light leaves a spot as bright in every photo. Where it is not, and lights of their own say why, the thing was turned: before the lamps the camera stood among, or at least in some light.
    const before = strife(views, null);
    for (const turns of [painter.looks.map((look) => look.axes()), undefined]) {
        const apart = findLight(surface, painter.soft, samples(true), kinds, turns);
        if (apart && strife(views, apart.falls) < before * 0.8) return { ...apart, each: true };
    }
    return { ...together, each: false };
}

/** How much photos differ in how bright one spot is, beyond what each is brighter than the other as a whole: the middle one of their logarithms, with each photo's light divided out. */
function strife(views: Views, falls: readonly Float32Array[] | null): number {
    const pairs = new Map<number, [off: number, weight: number][]>();
    for (const view of views) for (let i = 0; i < view.length; i++) for (let j = i + 1; j < view.length; j++) {
        if (view[i].weight < 0.15 || view[j].weight < 0.15) continue;
        const said = (k: number) => Math.log(view[k].colour[1]) - (falls ? Math.log(Math.max(falls[k][view[k].vertex], DIMMEST)) : 0), key = i * view.length + j, list = pairs.get(key);
        // As in `evened`: shine hardly shows on what is light.
        const one: [number, number] = [said(j) - said(i), Math.min(view[i].colour[1], view[j].colour[1]) ** 2];
        if (list) list.push(one); else pairs.set(key, [one]);
    }
    const all = [...pairs.values()].flatMap((list) => { const middle = middleOf(list.map(([v]) => v), list.map(([, w]) => w)); return list.map(([v, w]) => [Math.abs(v - middle), w]); });
    return middleOf(all.map(([v]) => v), all.map(([, w]) => w));
}

/** The soft colour of every vertex, as logarithms: the photos' where they show it, and elsewhere what is around flows in. */
function lowerColours(painter: Painter, area: Float32Array): Float32Array {
    const { surface: { at, index, kind, takes, kinds }, near } = painter, vertices = at.length / 3;
    const colour = new Float32Array(vertices * 3), known = new Float32Array(vertices), one = new Float64Array(7), kindAt = new Int32Array(vertices).fill(-1);
    for (let t = 0; t < kind.length; t++) {
        if (!takes[t]) continue;
        const sure = painter.see(t, 1 / 3, 1 / 3, one), w = step(...SEEN, sure) * (area[t] + 1e-12);
        for (let c = 0; c < 3; c++) {
            const v = near.same[index[t * 3 + c]];
            kindAt[v] = kind[t];
            for (let k = 0; k < 3; k++) colour[v * 3 + k] += one[k] * w;
            known[v] += w;
        }
    }
    const spread = new Float32Array(vertices), fixed = new Uint8Array(vertices), sums = Array.from({ length: kinds.length + 1 }, () => [0, 0, 0, 0]), marks: number[] = [];
    let front: number[] = [];
    for (const v of near.own) {
        if (!(known[v] > 0) || kindAt[v] < 0) continue;
        for (let k = 0; k < 3; k++) colour[v * 3 + k] /= known[v];
        fixed[v] = 1;
        spread[v] = 1;
        front.push(v);
        for (const s of [sums[kindAt[v]], sums[kinds.length]]) { for (let k = 0; k < 3; k++) s[k] += colour[v * 3 + k]; s[3]++; }
        marks.push(v);
    }
    // Ring after ring outwards, and then evened out.
    const order: number[] = [];
    while (front.length > 0) {
        const next: number[] = [];
        for (const v of front) for (let i = near.start[v]; i < near.start[v + 1]; i++) { const w = near.list[i]; if (spread[w] === 0) { spread[w] = 2; next.push(w); } }
        for (const w of next) {
            let n = 0;
            for (let i = near.start[w]; i < near.start[w + 1]; i++) { const v = near.list[i]; if (spread[v] === 1) { n++; for (let k = 0; k < 3; k++) colour[w * 3 + k] += colour[v * 3 + k]; } }
            for (let k = 0; k < 3; k++) colour[w * 3 + k] /= n || 1;
        }
        for (const w of next) spread[w] = 1;
        order.push(...next);
        front = next;
    }
    for (let round = 0; round < 300; round++) for (const v of round % 2 ? order : [...order].reverse()) {
        const a = near.start[v], b = near.start[v + 1];
        for (let k = 0; k < 3; k++) {
            let sum = 0;
            for (let i = a; i < b; i++) sum += colour[near.list[i] * 3 + k];
            colour[v * 3 + k] = sum / (b - a);
        }
    }
    // What nothing seen runs on into: the nearest seen place of its kind.
    const few = marks.filter((_, i) => i % Math.max(1, Math.floor(marks.length / 4000)) === 0);
    for (const v of near.own) {
        if (spread[v] !== 0 || kindAt[v] < 0) continue;
        const same = sums[kindAt[v]][3] > 0;
        let best = -1, least = Infinity;
        for (const w of few) {
            if (same && kindAt[w] !== kindAt[v]) continue;
            const d = (at[v * 3] - at[w * 3]) ** 2 + (at[v * 3 + 1] - at[w * 3 + 1]) ** 2 + (at[v * 3 + 2] - at[w * 3 + 2]) ** 2;
            if (d < least) { least = d; best = w; }
        }
        for (let k = 0; k < 3; k++) colour[v * 3 + k] = best < 0 ? Math.log(0.2) : colour[best * 3 + k];
    }
    for (let v = 0; v < vertices; v++) if (near.same[v] !== v) for (let k = 0; k < 3; k++) colour[v * 3 + k] = colour[near.same[v] * 3 + k];
    return colour;
}

/** World units to a pixel of `look` where it sees the surface best. */
function finestOf(look: PhotoLook, { at }: WrapSurface, painter: Painter, i: number): number {
    const way = new Float64Array(3), all: number[] = [];
    for (let v = 0; v < at.length / 3; v += 37) if (painter.angle[v * painter.count + i] > 0.3) all.push(1 / look.toward(at[v * 3], at[v * 3 + 1], at[v * 3 + 2], way));
    return all.length > 0 ? all.sort((a, b) => a - b)[Math.floor(all.length / 10)] : Infinity;
}

function bestLayout(surface: WrapSurface, area: number, finest: number, most: number): WrapLayout {
    let texel = Math.max(Math.sqrt((area * 1.1) / most) / WRAP_TILE.inner, Number.isFinite(finest) ? finest * 0.85 : 0);
    for (let round = 0; round < 60; round++, texel *= 1.07) {
        const layout = layOut(surface, texel, most);
        if (layout) return layout;
    }
    throw new Error("The surface is too large for its picture.");
}

const ACROSS = [2, 0, 0], UP = [1, 2, 1];

/** For each kind, its grain on what stands upright and on what lies: the best seen square of each, flat on. */
function grainsOf(painter: Painter, texel: number, kinds: number): Map<number, (Grain | null)[]> {
    const { surface } = painter, { at, index, kind, takes, min, max } = surface, out = new Map<number, (Grain | null)[]>(), one = new Float64Array(7), COARSE = 8;
    const best = new Map<string, { grain: () => Grain; size: number }>();
    for (let axis = 0; axis < 3; axis++) for (const way of [1, -1]) {
        const u = ACROSS[axis], v = UP[axis], cell = texel * COARSE, wide = Math.ceil((max[u] - min[u]) / cell) + 1, high = Math.ceil((max[v] - min[v]) / cell) + 1;
        const draw = (x0: number, y0: number, w: number, h: number, unit: number, hit: (i: number, t: number, b: number, c: number) => void) => {
            const depth = new Float32Array(w * h).fill(-Infinity), face = new Int32Array(w * h).fill(-1), bs = new Float32Array(w * h), cs = new Float32Array(w * h);
            for (let t = 0; t < kind.length; t++) {
                const p = [index[t * 3] * 3, index[t * 3 + 1] * 3, index[t * 3 + 2] * 3], x = p.map((q) => (at[q + u] - x0) / unit), y = p.map((q) => (at[q + v] - y0) / unit);
                eachPixel(x[0], y[0], x[1], y[1], x[2], y[2], 0, 0, w, h, (px, py, b, c) => {
                    const d = (at[p[0] + axis] * (1 - b - c) + at[p[1] + axis] * b + at[p[2] + axis] * c) * way, i = py * w + px;
                    if (d > depth[i]) { depth[i] = d; face[i] = t; bs[i] = b; cs[i] = c; }
                });
            }
            for (let i = 0; i < w * h; i++) if (face[i] >= 0 && takes[face[i]]) hit(i, face[i], bs[i], cs[i]);
        };
        const good = new Map<number, Float32Array>();
        draw(min[u], min[v], wide, high, cell, (i, t, b, c) => {
            const v0 = index[t * 3];
            if (painter.soft[v0 * 3 + axis] * way < 0.72 || painter.see(t, b, c, one) < 0.1 || one[6] < 0.22) return;
            let of = good.get(kind[t]);
            if (!of) good.set(kind[t], (of = new Float32Array(wide * high).fill(-1)));
            of[i] = Math.abs(one[4]);
        });
        for (const [k, of] of good) {
            const square = bestSquare(of, wide, high, [48, 32, 24, 16, 12, 8]), key = `${k},${axis === 1 ? 1 : 0}`;
            if (!square || (best.get(key)?.size ?? 0) >= square.size) continue;
            best.set(key, { size: square.size, grain: () => {
                const size = square.size * COARSE, data = new Float32Array(size * size * 3), mean = [0, 0, 0];
                let n = 0;
                draw(min[u] + square.x * cell, min[v] + square.y * cell, size, size, texel, (i, t, b, c) => {
                    if (kind[t] !== k || painter.see(t, b, c, one) < 0.05) return;
                    n++;
                    for (let q = 0; q < 3; q++) mean[q] += data[i * 3 + q] = one[3 + q];
                });
                for (let i = 0; i < data.length; i++) if (data[i] !== 0) data[i] -= mean[i % 3] / n;
                return evenGrain({ size, data });
            } });
        }
    }
    for (let k = 0; k < kinds; k++) {
        const pair = [0, 1].map((lies) => best.get(`${k},${lies}`)?.grain() ?? null);
        if (pair[0] || pair[1]) out.set(k, pair);
    }
    return out;
}

interface Colourer {
    grains: Map<number, (Grain | null)[]>;
    /** Puts what a place of a triangle looks like into `rgb` at `to`, linear, and answers how much of that a photo says. */
    at(t: number, b: number, c: number, rgb: Float32Array, to: number): number;
}

function colourer(painter: Painter, texel: number, grains: Colourer["grains"], below: Float32Array): Colourer {
    const { surface: { index, kind, at }, soft } = painter, one = new Float64Array(7), more = new Float64Array(3), n = new Float64Array(3), p = new Float64Array(3);
    return {
        grains,
        at(t, b, c, rgb, to) {
            const a = 1 - b - c, sure = step(...SEEN, painter.see(t, b, c, one)), sharp = step(...SHARP, one[6]), v0 = index[t * 3], v1 = index[t * 3 + 1], v2 = index[t * 3 + 2];
            if (sure < 1 || sharp < 1) {
                for (let k = 0; k < 3; k++) {
                    n[k] = Math.abs(soft[v0 * 3 + k] * a + soft[v1 * 3 + k] * b + soft[v2 * 3 + k] * c) ** 4;
                    p[k] = (at[v0 * 3 + k] * a + at[v1 * 3 + k] * b + at[v2 * 3 + k] * c) / texel;
                    more[k] = 0;
                }
                const pair = grains.get(kind[t]);
                if (pair) {
                    const all = Math.hypot(n[0], n[1], n[2]) || 1;
                    for (let axis = 0; axis < 3; axis++) if (n[axis] / all > 0.03) moreOf((axis === 1 ? pair[1] ?? pair[0] : pair[0] ?? pair[1])!, p[ACROSS[axis]], p[UP[axis]], axis * 7 + kind[t], n[axis] / all, more);
                }
                for (let k = 0; k < 3; k++) {
                    const under = below[v0 * 3 + k] * a + below[v1 * 3 + k] * b + below[v2 * 3 + k] * c;
                    one[k] = one[k] * sure + under * (1 - sure);
                    // As strong where the two meet as each by itself.
                    one[3 + k] = (one[3 + k] * sharp + more[k] * (1 - sharp)) / Math.hypot(sharp, 1 - sharp);
                }
            }
            for (let k = 0; k < 3; k++) rgb[to + k] = Math.exp(one[k] + one[3 + k]);
            return sure;
        },
    };
}

interface FlatFit {
    piece: number;
    sheet: number;
    /** How much of the world is across the picture. */
    span: number;
}

const onSheet = ({ kind, kinds, takes, sheet }: WrapSurface, piece: number, on: number) => (t: number) => takes[t] === 1 && kinds[kind[t]].piece === piece && sheet[t] === on;

/** How a sheet of a piece lies in its picture; `null` where that cannot take a photo, unless that is `known`. */
function flatFit(surface: WrapSurface, piece: number, sheet: number, known: boolean): FlatFit | null {
    const { uv, index, at } = surface, on = onSheet(surface, piece, sheet), own: number[] = [];
    let real = 0;
    for (let t = 0; t < index.length / 3; t++) {
        if (!on(t)) continue;
        own.push(index[t * 3], index[t * 3 + 1], index[t * 3 + 2]);
        real += Math.hypot(...faceNormal(at, index[t * 3], index[t * 3 + 1], index[t * 3 + 2])) / 2;
    }
    const flat = flatArea(uv, own);
    return flat === null && !known ? null : { piece, sheet, span: Math.sqrt(real / (flat || 1)) };
}

/** How much of a picture triangles take up by their `uv`. `null` where a picture there cannot take a photo: they reach out of it, or two spots share a pixel. */
export function flatArea(uv: ArrayLike<number>, index: ArrayLike<number>): number | null {
    const size = 512, used = new Uint8Array(size * size);
    let twice = 0, once = 0, flat = 0;
    for (let t = 0; t + 2 < index.length; t += 3) {
        const [i, j, k] = [index[t], index[t + 1], index[t + 2]], c = [uv[i * 2], uv[i * 2 + 1], uv[j * 2], uv[j * 2 + 1], uv[k * 2], uv[k * 2 + 1]];
        if (c.some((v) => !(v >= -0.001 && v <= 1.001))) return null;
        flat += Math.abs((c[2] - c[0]) * (c[5] - c[1]) - (c[3] - c[1]) * (c[4] - c[0])) / 2;
        const [ax, ay, bx, by, cx, cy] = c.map((v) => v * size);
        eachPixel(ax, ay, bx, by, cx, cy, 0, 0, size, size, (x, y, b, w) => {
            // Its edges it shares with the next.
            if (b < 0.02 || w < 0.02 || b + w > 0.98) return;
            if (used[y * size + x]++) twice++; else once++;
        });
    }
    return flat > 0 && twice <= 0.02 * (once + 1) ? flat : null;
}

function paintFlat(surface: WrapSurface, { piece, sheet }: FlatFit, size: number, colour: Colourer): WrapPicture {
    const data = new Uint8Array(size * size * 4).fill(255), seen = new Uint8Array(size * size), full = new Uint8Array(size * size), rgb = new Float32Array(3);
    const { uv, index } = surface, on = onSheet(surface, piece, sheet);
    for (let t = 0; t < index.length / 3; t++) {
        if (!on(t)) continue;
        const [i, j, k] = [index[t * 3] * 2, index[t * 3 + 1] * 2, index[t * 3 + 2] * 2];
        eachPixel(uv[i] * size, uv[i + 1] * size, uv[j] * size, uv[j + 1] * size, uv[k] * size, uv[k + 1] * size, 0, 0, size, size, (x, y, b, c) => {
            const to = y * size + x;
            if (full[to]) return;
            full[to] = 1;
            seen[to] = Math.round(255 * colour.at(t, b, c, rgb, 0));
            for (let q = 0; q < 3; q++) data[to * 4 + q] = Math.round(255 * toSrgb(Math.min(1, rgb[q])));
        });
    }
    // Past the edge of each patch its colours run on, for a smaller picture to draw on.
    let front: number[] = [], mean = [0, 0, 0], n = 0;
    for (let i = 0; i < full.length; i++) {
        if (!full[i]) continue;
        if (n++ % 64 === 0) for (let q = 0; q < 3; q++) mean[q] += data[i * 4 + q];
        front.push(i);
    }
    mean = mean.map((v) => v / Math.ceil(n / 64 || 1));
    for (let round = 0; round < 16; round++) {
        const next: number[] = [];
        for (const i of front) {
            const x = i % size, y = Math.floor(i / size);
            for (const j of [x > 0 ? i - 1 : i, x < size - 1 ? i + 1 : i, y > 0 ? i - size : i, y < size - 1 ? i + size : i]) {
                if (full[j]) continue;
                full[j] = 1;
                data.copyWithin(j * 4, i * 4, i * 4 + 3);
                seen[j] = seen[i];
                next.push(j);
            }
        }
        front = next;
    }
    for (let i = 0; i < full.length; i++) if (!full[i]) for (let q = 0; q < 3; q++) data[i * 4 + q] = mean[q];
    return { color: { width: size, height: size, data }, seen };
}

function paint(surface: WrapSurface, layout: WrapLayout, perRow: number, colour: Colourer): WrapPicture {
    const rows = Math.ceil(layout.tiles.length / perRow), row = perRow * TILE;
    const into: StagePicture3D = { width: row, height: rows * TILE, data: new Uint8Array(row * rows * TILE * 4).fill(255) }, seen = new Uint8Array(row * rows * TILE);
    const faces: TileFaces = { triangle: new Int32Array(TILE * TILE), b: new Float32Array(TILE * TILE), c: new Float32Array(TILE * TILE) }, rgb = new Float32Array(TILE * TILE * 3), full = new Uint8Array(TILE * TILE);
    layout.tiles.forEach((tile, number) => {
        facesOf(surface, layout, tile, faces);
        const left = (number % perRow) * TILE, top = Math.floor(number / perRow) * TILE;
        full.fill(0);
        for (let i = 0; i < TILE * TILE; i++) {
            if (faces.triangle[i] < 0) continue;
            full[i] = 1;
            seen[(top + Math.floor(i / TILE)) * row + left + (i % TILE)] = Math.round(colour.at(faces.triangle[i], faces.b[i], faces.c[i], rgb, i * 3) * 255);
        }
        outwards(rgb, full);
        for (let i = 0; i < TILE * TILE; i++) {
            const o = ((top + Math.floor(i / TILE)) * row + left + (i % TILE)) * 4;
            for (let k = 0; k < 3; k++) into.data[o + k] = Math.round(255 * toSrgb(Math.min(1, rgb[i * 3 + k])));
        }
    });
    return { color: into, seen };
}

/** Pixels of a tile with no surface in them take what is beside them, a few deep, and beyond that the mean, for a smaller picture to draw on. */
function outwards(rgb: Float32Array, full: Uint8Array): void {
    const mean = [0, 0, 0];
    let n = 0;
    for (let i = 0; i < full.length; i++) if (full[i]) { n++; for (let k = 0; k < 3; k++) mean[k] += rgb[i * 3 + k]; }
    if (n === full.length) return;
    for (let round = 1; round <= 8; round++) for (let i = 0; i < full.length; i++) {
        if (full[i]) continue;
        const x = i % TILE, y = Math.floor(i / TILE);
        let count = 0, r = 0, g = 0, b = 0;
        for (let v = Math.max(0, y - 1); v <= Math.min(TILE - 1, y + 1); v++) for (let u = Math.max(0, x - 1); u <= Math.min(TILE - 1, x + 1); u++) {
            const j = v * TILE + u;
            if (full[j] && full[j] <= round) { count++; r += rgb[j * 3]; g += rgb[j * 3 + 1]; b += rgb[j * 3 + 2]; }
        }
        if (count > 0) { full[i] = round + 1; rgb[i * 3] = r / count; rgb[i * 3 + 1] = g / count; rgb[i * 3 + 2] = b / count; }
    }
    for (let i = 0; i < full.length; i++) if (!full[i]) for (let k = 0; k < 3; k++) rgb[i * 3 + k] = mean[k] / (n || 1);
}
