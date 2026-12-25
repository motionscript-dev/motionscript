import { eachPixel, faceNormal } from "./raster";

export interface UnwrapOptions {
    /** Which picture the places are for: its side in pixels, and how many stay free around each patch. Defaults 2048 and 6. */
    size?: number;
    gap?: number;
}

/** A mesh with a place in one square picture for every spot of it. */
export interface Unwrapped {
    /** 2 numbers a vertex, 0 to 1 from the picture's top left, as a GLB file's `TEXCOORD_0`. */
    uv: Float32Array;
    /** Three vertices a triangle, in the order they were given. */
    index: Uint32Array;
    /** The given vertex each one is. One on a seam is there once for each patch it is in. */
    from: Uint32Array;
    /** Units to a pixel of the picture, and the share of the picture in use. */
    texel: number;
    used: number;
    patches: number;
}

/** As far as a patch bends away from its own plane: beyond, what lies on it would be squeezed. */
const BEND = 0.62;
/** What a triangle of a rough surface may lean, that its smooth surroundings do not. */
const LEAN = 0.15;

/**
 * Cuts a surface into patches that are nearly flat, lays each on its own plane, and packs them in a square. Patches
 * grow from where the surface is flattest, always by the neighbour that bends least away (Cohen-Steiner et al., 2004),
 * and one that would come to lie over itself is cut there. Lengths on the surface are kept, but for what a patch bends.
 */
export function unwrap(position: ArrayLike<number>, normal: ArrayLike<number> | null, index: ArrayLike<number>, { size = 2048, gap = 6 }: UnwrapOptions = {}): Unwrapped {
    const count = Math.floor(index.length / 3), faces = Float32Array.from({ length: count * 3 }), area = new Float32Array(count);
    let whole = 0;
    for (let t = 0; t < count; t++) {
        const n = faceNormal(position, index[t * 3], index[t * 3 + 1], index[t * 3 + 2]), l = Math.hypot(n[0], n[1], n[2]);
        whole += area[t] = l / 2;
        for (let k = 0; k < 3; k++) faces[t * 3 + k] = l > 0 ? n[k] / l : 0;
    }
    if (count === 0 || !(whole > 0)) return { uv: new Float32Array(0), index: new Uint32Array(0), from: new Uint32Array(0), texel: 0, used: 0, patches: 0 };
    const beside = besides(position, index, count), soft = softened(faces, area, beside, normal, index);
    const patch = grown(faces, soft, area, beside, whole);
    const texel = Math.sqrt(whole / 0.6) / size;
    let laid = layFlat(position, index, faces, area, patch, texel);
    laid = apart(laid, position, index, texel);
    return packed(laid, position, index, whole, size, gap);
}

/** The triangle across each side, or -1. By place, so that a mesh whose vertices are split hangs together. */
function besides(position: ArrayLike<number>, index: ArrayLike<number>, count: number): Int32Array {
    const vertices = Math.floor(position.length / 3), same = new Uint32Array(vertices);
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < position.length; i++) { if (position[i] < lo) lo = position[i]; if (position[i] > hi) hi = position[i]; }
    const grain = Math.max((hi - lo) * 1e-6, 1e-12), heads = new Map<number, number>(), after = new Int32Array(vertices).fill(-1);
    for (let v = 0; v < vertices; v++) {
        const at = [0, 1, 2].map((k) => Math.round((position[v * 3 + k] - lo) / grain)), key = Math.imul(at[0], 73856093) ^ Math.imul(at[1], 19349663) ^ Math.imul(at[2], 83492791);
        let w = heads.get(key) ?? -1;
        while (w >= 0 && Math.abs(position[v * 3] - position[w * 3]) + Math.abs(position[v * 3 + 1] - position[w * 3 + 1]) + Math.abs(position[v * 3 + 2] - position[w * 3 + 2]) > grain * 2) w = after[w];
        if (w >= 0) { same[v] = w; continue; }
        same[v] = v;
        after[v] = heads.get(key) ?? -1;
        heads.set(key, v);
    }
    const out = new Int32Array(count * 3).fill(-1), sides = new Map<number, number>();
    for (let e = 0; e < count * 3; e++) {
        const a = same[index[e]], b = same[index[e - (e % 3) + ((e + 1) % 3)]], key = Math.min(a, b) * vertices + Math.max(a, b), other = sides.get(key);
        if (other === undefined) { sides.set(key, e); continue; }
        // A third triangle on a side stays outside.
        if (out[other] >= 0) continue;
        out[other] = Math.floor(e / 3);
        out[e] = Math.floor(other / 3);
    }
    return out;
}

/** Which way each triangle and its surroundings face, so that rough stone does not fall into crumbs. */
function softened(faces: Float32Array, area: Float32Array, beside: Int32Array, normal: ArrayLike<number> | null, index: ArrayLike<number>): Float32Array {
    let from: Float32Array = faces.slice(), to: Float32Array = new Float32Array(faces.length);
    if (normal) for (let t = 0; t < area.length; t++) for (let k = 0; k < 3; k++) from[t * 3 + k] += (normal[index[t * 3] * 3 + k] + normal[index[t * 3 + 1] * 3 + k] + normal[index[t * 3 + 2] * 3 + k]) / 3;
    for (let round = 0; round < 12; round++) {
        for (let t = 0; t < area.length; t++) {
            let x = from[t * 3] * area[t] * 2, y = from[t * 3 + 1] * area[t] * 2, z = from[t * 3 + 2] * area[t] * 2;
            for (let s = 0; s < 3; s++) {
                const o = beside[t * 3 + s];
                // Across a hard edge is another side of the thing.
                if (o < 0 || faces[t * 3] * faces[o * 3] + faces[t * 3 + 1] * faces[o * 3 + 1] + faces[t * 3 + 2] * faces[o * 3 + 2] < 0.6) continue;
                x += from[o * 3] * area[o]; y += from[o * 3 + 1] * area[o]; z += from[o * 3 + 2] * area[o];
            }
            const l = Math.hypot(x, y, z) || 1;
            to[t * 3] = x / l; to[t * 3 + 1] = y / l; to[t * 3 + 2] = z / l;
        }
        [from, to] = [to, from];
    }
    return from;
}

/** Of each triangle, its patch. */
function grown(faces: Float32Array, soft: Float32Array, area: Float32Array, beside: Int32Array, whole: number): Int32Array {
    const count = area.length, patch = new Int32Array(count).fill(-1), heap = new Heap();
    const bend = Float32Array.from(area, (_, t) => { let most = 0; for (let s = 0; s < 3; s++) { const o = beside[t * 3 + s]; if (o >= 0) most = Math.max(most, 1 - (soft[t * 3] * soft[o * 3] + soft[t * 3 + 1] * soft[o * 3 + 1] + soft[t * 3 + 2] * soft[o * 3 + 2])); } return most; });
    const seeds = Uint32Array.from(bend.keys()).sort((a, b) => bend[a] - bend[b]), sums: number[] = [], sizes: number[] = [];
    const turn = (p: number, n: Float32Array, t: number) => { const l = Math.hypot(sums[p * 3], sums[p * 3 + 1], sums[p * 3 + 2]) || 1; return (sums[p * 3] * n[t * 3] + sums[p * 3 + 1] * n[t * 3 + 1] + sums[p * 3 + 2] * n[t * 3 + 2]) / l; };
    const take = (p: number, t: number) => {
        patch[t] = p;
        sizes[p] += area[t];
        for (let k = 0; k < 3; k++) sums[p * 3 + k] += soft[t * 3 + k] * area[t];
        for (let s = 0; s < 3; s++) { const o = beside[t * 3 + s]; if (o >= 0 && patch[o] < 0) heap.push(1 - turn(p, soft, o), o); }
    };
    for (const seed of seeds) {
        if (patch[seed] >= 0) continue;
        const p = sizes.length;
        sizes.push(0);
        sums.push(0, 0, 0);
        heap.clear();
        take(p, seed);
        for (let t = heap.pop(); t >= 0; t = heap.pop()) if (patch[t] < 0 && turn(p, soft, t) > BEND && turn(p, faces, t) > LEAN) take(p, t);
    }
    // Crumbs go to the neighbour whose plane they fit best, as long as they do not turn over on it.
    for (let round = 0; round < 6; round++) {
        let moved = false;
        for (let t = 0; t < count; t++) {
            const own = patch[t];
            if (sizes[own] > whole * 4e-4) continue;
            let best = -1, most = LEAN;
            for (let s = 0; s < 3; s++) {
                const o = beside[t * 3 + s];
                if (o < 0 || patch[o] === own || sizes[patch[o]] <= sizes[own]) continue;
                const fit = turn(patch[o], faces, t);
                if (fit > most) { most = fit; best = patch[o]; }
            }
            if (best < 0) continue;
            patch[t] = best;
            sizes[own] -= area[t];
            sizes[best] += area[t];
            moved = true;
        }
        if (!moved) break;
    }
    return patch;
}

/** Smallest first. */
class Heap {
    private readonly costs: number[] = [];
    private readonly items: number[] = [];
    clear(): void { this.costs.length = this.items.length = 0; }
    push(cost: number, item: number): void {
        const { costs, items } = this;
        let i = costs.length;
        costs.push(cost);
        items.push(item);
        while (i > 0) {
            const up = (i - 1) >> 1;
            if (costs[up] <= cost) break;
            costs[i] = costs[up]; items[i] = items[up];
            i = up;
        }
        costs[i] = cost; items[i] = item;
    }
    /** -1 where there is none. */
    pop(): number {
        const { costs, items } = this;
        if (costs.length === 0) return -1;
        const out = items[0], cost = costs.pop()!, item = items.pop()!, n = costs.length;
        if (n === 0) return out;
        let i = 0;
        for (let down = 1; down < n; down = i * 2 + 1) {
            if (down + 1 < n && costs[down + 1] < costs[down]) down++;
            if (costs[down] >= cost) break;
            costs[i] = costs[down]; items[i] = items[down];
            i = down;
        }
        costs[i] = cost; items[i] = item;
        return out;
    }
}

/** A patch on its plane, turned to fill its box: `flat` has six numbers a triangle, in units. */
interface Flat {
    triangles: number[];
    flat: Float32Array;
    width: number;
    height: number;
}

function layFlat(position: ArrayLike<number>, index: ArrayLike<number>, faces: Float32Array, area: Float32Array, patch: Int32Array, texel: number): Flat[] {
    const members = new Map<number, number[]>();
    patch.forEach((p, t) => { const list = members.get(p); if (list) list.push(t); else members.set(p, [t]); });
    return [...members.values()].map((triangles) => {
        const n = [0, 0, 0];
        for (const t of triangles) for (let k = 0; k < 3; k++) n[k] += faces[t * 3 + k] * area[t];
        const l = Math.hypot(n[0], n[1], n[2]), z = l > 0 ? n.map((v) => v / l) : [0, 0, 1];
        const r = [z[2], 0, -z[0]], rl = Math.hypot(r[0], r[2]), x = rl > 1e-6 ? [r[0] / rl, 0, r[2] / rl] : [1, 0, 0];
        // Down on the thing is down in the picture.
        const y = [x[1] * z[2] - x[2] * z[1], x[2] * z[0] - x[0] * z[2], x[0] * z[1] - x[1] * z[0]];
        const flat = new Float32Array(triangles.length * 6);
        triangles.forEach((t, i) => {
            for (let c = 0; c < 3; c++) {
                const v = index[t * 3 + c] * 3;
                flat[i * 6 + c * 2] = position[v] * x[0] + position[v + 1] * x[1] + position[v + 2] * x[2];
                flat[i * 6 + c * 2 + 1] = position[v] * y[0] + position[v + 1] * y[1] + position[v + 2] * y[2];
            }
        });
        return boxed(triangles, flat, texel);
    });
}

/** In the turn whose box is smallest, from 0. */
function boxed(triangles: number[], flat: Float32Array, texel: number): Flat {
    let best = { angle: 0, room: Infinity };
    const box = (angle: number) => {
        const c = Math.cos(angle), s = Math.sin(angle);
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (let i = 0; i < flat.length; i += 2) {
            const x = flat[i] * c - flat[i + 1] * s, y = flat[i] * s + flat[i + 1] * c;
            if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        }
        return { c, s, x0, y0, width: x1 - x0, height: y1 - y0 };
    };
    for (let k = 0; k < 18; k++) {
        const angle = (k * Math.PI) / 36, { width, height } = box(angle), room = (width + texel * 8) * (height + texel * 8);
        if (room < best.room * 0.97) best = { angle, room };
    }
    const { c, s, x0, y0, width, height } = box(best.angle), out = new Float32Array(flat.length);
    for (let i = 0; i < flat.length; i += 2) { out[i] = flat[i] * c - flat[i + 1] * s - x0; out[i + 1] = flat[i] * s + flat[i + 1] * c - y0; }
    return { triangles, flat: out, width, height };
}

/** Takes out of each patch what lies over another part of it, as a patch of its own. */
function apart(patches: Flat[], position: ArrayLike<number>, index: ArrayLike<number>, texel: number): Flat[] {
    const out: Flat[] = [], next = [...patches];
    for (let guard = 0; next.length > 0 && guard < 200000; guard++) {
        const patch = next.pop()!, { triangles, flat, width, height } = patch;
        if (triangles.length < 3) { out.push(patch); continue; }
        const wide = Math.ceil(width / texel) + 2, high = Math.ceil(height / texel) + 2, owner = new Int32Array(wide * high).fill(-1), over = new Uint8Array(triangles.length);
        const shares = (a: number, b: number) => { for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) { const v = index[triangles[a] * 3 + i] * 3, w = index[triangles[b] * 3 + j] * 3; if (v === w || (position[v] === position[w] && position[v + 1] === position[w + 1] && position[v + 2] === position[w + 2])) return true; } return false; };
        let some = false;
        for (let i = 0; i < triangles.length; i++) {
            const p = (k: number) => flat[i * 6 + k] / texel + 0.5;
            const hits: number[] = [];
            eachPixel(p(0), p(1), p(2), p(3), p(4), p(5), 0, 0, wide, high, (x, y) => {
                const at = y * wide + x, other = owner[at];
                if (other >= 0 && !shares(i, other)) over[i] = 1; else hits.push(at);
            });
            if (over[i]) some = true; else for (const at of hits) owner[at] = i;
        }
        if (!some) { out.push(patch); continue; }
        const part = (wanted: number) => {
            const kept = triangles.map((_, i) => i).filter((i) => over[i] === wanted), own = new Float32Array(kept.length * 6);
            kept.forEach((i, k) => own.set(flat.subarray(i * 6, i * 6 + 6), k * 6));
            return boxed(kept.map((i) => triangles[i]), own, texel);
        };
        out.push(...pieces(part(0), position, index, texel));
        next.push(...pieces(part(1), position, index, texel));
    }
    return out;
}

/** A patch that no longer hangs together, as those that do. */
function pieces(patch: Flat, position: ArrayLike<number>, index: ArrayLike<number>, texel: number): Flat[] {
    const { triangles, flat } = patch, root = triangles.map((_, i) => i), of = (i: number): number => { while (root[i] !== i) i = root[i] = root[root[i]]; return i; }, corners = new Map<string, number>();
    triangles.forEach((t, i) => {
        for (let c = 0; c < 3; c++) {
            const v = index[t * 3 + c] * 3, key = `${position[v]},${position[v + 1]},${position[v + 2]}`, other = corners.get(key);
            if (other === undefined) corners.set(key, i); else root[of(i)] = of(other);
        }
    });
    const groups = new Map<number, number[]>();
    triangles.forEach((_, i) => { const r = of(i), list = groups.get(r); if (list) list.push(i); else groups.set(r, [i]); });
    return [...groups.values()].map((group) => {
        const own = new Float32Array(group.length * 6);
        group.forEach((i, k) => own.set(flat.subarray(i * 6, i * 6 + 6), k * 6));
        return boxed(group.map((i) => triangles[i]), own, texel);
    });
}

/** Tallest first, each where it ends highest up, over a line of what is taken so far (Jylänki's "skyline"). */
function packAt(patches: readonly Flat[], order: readonly number[], perUnit: number, size: number, gap: number): Float32Array | null {
    const out = new Float32Array(patches.length * 3);
    let line: { x: number; y: number; w: number }[] = [{ x: 0, y: 0, w: size }];
    for (const p of order) {
        const { width, height } = patches[p];
        let w = Math.ceil(width * perUnit) + gap + 1, h = Math.ceil(height * perUnit) + gap + 1, best = Infinity, at = -1, lie = 0, x = 0, y = 0;
        for (const turned of [0, 1]) {
            const [a, b] = turned ? [h, w] : [w, h];
            for (let i = 0; i < line.length; i++) {
                if (line[i].x + a > size) break;
                let top = 0;
                for (let k = i, left = a; left > 0; k++) { top = Math.max(top, line[k].y); left -= line[k].w; }
                if (top + b <= size && top + b < best) { best = top + b; at = i; lie = turned; x = line[i].x; y = top; }
            }
        }
        if (at < 0) return null;
        if (lie) [w, h] = [h, w];
        out.set([x, y, lie], p * 3);
        const next: typeof line = [];
        for (const step of line) {
            if (step.x + step.w <= x || step.x >= x + w) { next.push(step); continue; }
            if (step.x < x) next.push({ x: step.x, y: step.y, w: x - step.x });
            if (step.x <= x) next.push({ x, y: y + h, w });
            if (step.x + step.w > x + w) next.push({ x: x + w, y: step.y, w: step.x + step.w - x - w });
        }
        line = next;
    }
    return out;
}

function packed(patches: Flat[], position: ArrayLike<number>, index: ArrayLike<number>, whole: number, size: number, gap: number): Unwrapped {
    const order = patches.map((_, i) => i).sort((a, b) => Math.max(patches[b].height, patches[b].width) - Math.max(patches[a].height, patches[a].width));
    let low = 0, high = size / Math.sqrt(whole), places: Float32Array | null = null, perUnit = 0;
    for (let round = 0; round < 40 && (round < 9 || !places); round++) {
        const middle = low === 0 && !places ? high * 0.8 ** round * 0.95 : (low + high) / 2, found = packAt(patches, order, middle, size, gap);
        if (found) { places = found; low = perUnit = middle; } else high = middle;
    }
    if (!places) throw new Error(`A picture of ${size} pixels is too small for ${patches.length} patches.`);
    const count = Math.floor(index.length / 3), uv: number[] = [], from: number[] = [], outIndex = new Uint32Array(count * 3), known = new Map<number, number>();
    patches.forEach(({ triangles, flat, height }, p) => {
        known.clear();
        const [left, top, lie] = [places![p * 3], places![p * 3 + 1], places![p * 3 + 2]], half = (gap + 1) / 2;
        triangles.forEach((t, i) => {
            for (let c = 0; c < 3; c++) {
                const v = index[t * 3 + c];
                let to = known.get(v);
                if (to === undefined) {
                    known.set(v, (to = from.length));
                    from.push(v);
                    const x = flat[i * 6 + c * 2], y = flat[i * 6 + c * 2 + 1];
                    // Turned, not mirrored: a normal picture's green stays on the right side.
                    const [a, b] = lie ? [height - y, x] : [x, y];
                    uv.push((left + half + a * perUnit) / size, (top + half + b * perUnit) / size);
                }
                outIndex[t * 3 + c] = to;
            }
        });
    });
    return { uv: Float32Array.from(uv), index: outIndex, from: Uint32Array.from(from), texel: 1 / perUnit, used: (whole * perUnit * perUnit) / (size * size), patches: patches.length };
}
