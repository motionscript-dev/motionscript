import { WRAP_MAP, WRAP_TILE, wrapNumber, wrapNumberRead } from "@motionscript/core";
import { eachPixel, faceNormal } from "./raster";
import type { WrapSurface } from "./surface";

/** Which of a place's numbers go across and up a tile, by the axis it faces along. */
const ACROSS = [2, 0, 0], UP = [1, 2, 1];
const { size: TILE, rim: RIM, inner: INNER } = WRAP_TILE;
/** A face goes into the tiles of every direction it looks along at least so well, of which the shader takes the best: 0.577 at the worst corner. */
const FACES = 0.2;

interface Grid {
    piece: number;
    origin: [number, number, number];
    cell: number;
    size: [number, number, number];
}

/** A square of the picture: what of the surface is seen along one axis, in one column of cells, from cell `from` to `to`. */
export interface WrapTile {
    grid: number;
    axis: number;
    up: boolean;
    i: number;
    j: number;
    from: number;
    to: number;
}

export interface WrapLayout {
    grids: Grid[];
    tiles: WrapTile[];
    /** World units to a pixel. */
    texel: number;
    /** Triangles over each column, by grid, axis and way: `columns[key][j * across + i]`. */
    columns: Map<number, Bins>;
}

interface Bins {
    across: number;
    down: number;
    start: Uint32Array;
    list: Uint32Array;
}

const keyOf = (grid: number, axis: number, up: boolean) => grid * 6 + axis * 2 + (up ? 0 : 1);

/** The tiles that hold all of the surface that takes the photos at `texel` world units to a pixel; `null` where that is more than `most` of them. */
export function layOut(surface: WrapSurface, texel: number, most: number): WrapLayout | null {
    const { own, index, kind, kinds, takes, scales } = surface;
    const boxes = new Map<number, { min: number[]; max: number[] }>();
    for (let t = 0; t < kind.length; t++) {
        if (!takes[t]) continue;
        const { piece } = kinds[kind[t]];
        let box = boxes.get(piece);
        if (!box) boxes.set(piece, (box = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] }));
        for (let c = 0; c < 3; c++) for (let k = 0; k < 3; k++) {
            const v = own[index[t * 3 + c] * 3 + k];
            if (v < box.min[k]) box.min[k] = v;
            if (v > box.max[k]) box.max[k] = v;
        }
    }
    const grids: Grid[] = [];
    for (const [piece, { min, max }] of [...boxes].sort((a, b) => a[0] - b[0])) {
        const read = (v: number) => wrapNumberRead(wrapNumber(v)), cell = read((texel * INNER) / scales[piece]);
        // Off the grid by part of a cell, so that a flat side at a round number does not lie on the border of two.
        const origin = min.map((v) => read(v - cell * 0.37)) as [number, number, number];
        const size = max.map((v, k) => Math.floor((v - origin[k]) / cell + 0.05) + 1) as [number, number, number];
        if (size.some((n) => n > 255)) return null;
        grids.push({ piece, origin, cell, size });
    }
    const layout: WrapLayout = { grids, tiles: [], texel, columns: new Map() };
    for (let g = 0; g < grids.length; g++) for (let axis = 0; axis < 3; axis++) for (const up of [true, false]) {
        const bins = binsOf(surface, grids[g], axis, up);
        layout.columns.set(keyOf(g, axis, up), bins);
        for (let j = 0; j < bins.down; j++) for (let i = 0; i < bins.across; i++) {
            const column = j * bins.across + i;
            if (bins.start[column] === bins.start[column + 1]) continue;
            for (const [from, to] of runsOf(surface, grids[g], axis, up, i, j, bins)) layout.tiles.push({ grid: g, axis, up, i, j, from, to });
            if (layout.tiles.length > most) return null;
        }
    }
    return layout;
}

function binsOf({ own, index, kind, kinds, takes }: WrapSurface, { piece, origin, cell, size }: Grid, axis: number, up: boolean): Bins {
    const u = ACROSS[axis], v = UP[axis], across = size[u], down = size[v], rim = RIM / INNER;
    const start = new Uint32Array(across * down + 1), boxes: number[] = [];
    for (let t = 0; t < kind.length; t++) {
        if (!takes[t] || kinds[kind[t]].piece !== piece) continue;
        const a = index[t * 3], b = index[t * 3 + 1], c = index[t * 3 + 2], n = faceNormal(own, a, b, c), l = Math.hypot(n[0], n[1], n[2]);
        if (!((up ? n[axis] : -n[axis]) > FACES * l)) continue;
        const lo = (k: number) => (Math.min(own[a * 3 + k], own[b * 3 + k], own[c * 3 + k]) - origin[k]) / cell - rim, hi = (k: number) => (Math.max(own[a * 3 + k], own[b * 3 + k], own[c * 3 + k]) - origin[k]) / cell + rim;
        const i0 = Math.max(0, Math.floor(lo(u))), i1 = Math.min(across - 1, Math.floor(hi(u))), j0 = Math.max(0, Math.floor(lo(v))), j1 = Math.min(down - 1, Math.floor(hi(v)));
        boxes.push(t, i0, i1, j0, j1);
        for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) start[j * across + i + 1]++;
    }
    for (let k = 0; k < across * down; k++) start[k + 1] += start[k];
    const next = start.slice(), list = new Uint32Array(start[across * down]);
    for (let k = 0; k < boxes.length; k += 5) for (let j = boxes[k + 3]; j <= boxes[k + 4]; j++) for (let i = boxes[k + 1]; i <= boxes[k + 2]; i++) list[next[j * across + i]++] = boxes[k];
    return { across, down, start, list };
}

/** Draws the triangles of a column, `inner` pixels to a cell and `rim` around it; `depth` is in cells along the axis. */
function eachInColumn({ own, index }: WrapSurface, { origin, cell }: Grid, axis: number, i: number, j: number, bins: Bins, inner: number, rim: number, hit: (at: number, depth: number, t: number, b: number, c: number) => void): void {
    const u = ACROSS[axis], v = UP[axis], wide = inner + 2 * rim, column = j * bins.across + i;
    for (let k = bins.start[column]; k < bins.start[column + 1]; k++) {
        const t = bins.list[k], a = index[t * 3] * 3, b = index[t * 3 + 1] * 3, c = index[t * 3 + 2] * 3;
        const x = (p: number) => ((own[p + u] - origin[u]) / cell - i) * inner + rim, y = (p: number) => ((own[p + v] - origin[v]) / cell - j) * inner + rim, z = (p: number) => (own[p + axis] - origin[axis]) / cell;
        const za = z(a), zb = z(b), zc = z(c);
        eachPixel(x(a), y(a), x(b), y(b), x(c), y(c), 0, 0, wide, wide, (px, py, wb, wc) => hit(py * wide + px, za + (zb - za) * wb + (zc - za) * wc, t, wb, wc));
    }
}

const COARSE = 14;
/** So far past its cells, in cells, a tile still takes a sheet as if it were in them, as the next one is. */
const PAST = 0.06;

/** The cells along a column the shader may ask for, put together as far as no two sheets of surface lie one behind the other in them. */
function runsOf(surface: WrapSurface, grid: Grid, axis: number, up: boolean, i: number, j: number, bins: Bins): [number, number][] {
    const deep = grid.size[axis], sheets: number[][] = [], needed = new Set<number>();
    const best = new Map<number, boolean>();
    const isBest = (t: number) => {
        let known = best.get(t);
        if (known === undefined) {
            const n = faceNormal(surface.own, surface.index[t * 3], surface.index[t * 3 + 1], surface.index[t * 3 + 2]).map(Math.abs);
            best.set(t, (known = n[axis] >= 0.97 * Math.max(n[0], n[1], n[2])));
        }
        return known;
    };
    eachInColumn(surface, grid, axis, i, j, bins, COARSE, 1, (at, depth, t) => {
        (sheets[at] ??= []).push(depth);
        if (isBest(t)) for (const by of [-0.07, 0.07]) needed.add(Math.min(deep - 1, Math.max(0, Math.floor(depth + by))));
    });
    const runs: [number, number][] = [];
    const clear = (from: number, to: number) => {
        let twice = 0;
        for (const depths of sheets) {
            if (!depths || depths.length < 2) continue;
            let least = Infinity, most = -Infinity;
            for (const d of depths) if (d >= from - PAST && d < to + 1 + PAST) { if (d < least) least = d; if (d > most) most = d; }
            if (most - least > 0.12) twice++;
        }
        return twice < 3;
    };
    for (const k of [...needed].sort((a, b) => a - b)) {
        const last = runs[runs.length - 1];
        if (last && k - last[1] <= 6 && clear(last[0], k)) last[1] = k; else runs.push([k, k]);
    }
    return runs;
}

/** What of the surface each pixel of a tile shows: the triangle, or -1, and its second and third corner's share. */
export interface TileFaces {
    triangle: Int32Array;
    b: Float32Array;
    c: Float32Array;
}

export function facesOf(surface: WrapSurface, { grids, columns }: WrapLayout, { grid, axis, up, i, j, from, to }: WrapTile, into: TileFaces): void {
    const depths = new Float32Array(TILE * TILE), way = up ? 1 : -1;
    into.triangle.fill(-1);
    /** Beside the run's cells a sheet still belongs to what runs on from it. */
    const outside = (d: number) => Math.max(from - PAST - d, d - to - 1 - PAST, 0);
    eachInColumn(surface, grids[grid], axis, i, j, columns.get(keyOf(grid, axis, up))!, INNER, RIM, (at, depth, t, b, c) => {
        const far = outside(depth);
        if (far > 0.6) return;
        if (into.triangle[at] >= 0) {
            const other = outside(depths[at]);
            if (far > other || (far === other && depth * way <= depths[at] * way)) return;
        }
        into.triangle[at] = t;
        into.b[at] = b;
        into.c[at] = c;
        depths[at] = depth;
    });
}

/** The map's pixels: the numbers of each piece, then for each way and cell the tile that holds it. */
export function mapOf({ grids, tiles }: WrapLayout, pieces: number, perRow: number): { width: number; height: number; data: Uint8Array } {
    const width = WRAP_MAP.width, head = Math.ceil((pieces * WRAP_MAP.piece) / width) * width;
    const bases: number[] = [];
    let total = head;
    for (const { size } of grids) { bases.push(total); total += 6 * size[0] * size[1] * size[2]; }
    const height = Math.ceil(total / width), data = new Uint8Array(width * height * 4);
    for (let i = 3; i < data.length; i += 4) data[i] = 255;
    grids.forEach(({ piece, origin, cell, size }, g) => {
        const base = bases[g];
        [...origin, cell].forEach((v, k) => data.set(wrapNumber(v), (piece * WRAP_MAP.piece + k) * 4));
        data.set(size, (piece * WRAP_MAP.piece + 4) * 4);
        data.set([base >> 16, (base >> 8) & 255, base & 255], (piece * WRAP_MAP.piece + 5) * 4);
    });
    // What a tile holds first, then up to two cells beside, for a form that was changed a little since.
    for (const beside of [0, 1, 2]) tiles.forEach(({ grid, axis, up, i, j, from, to }, n) => {
        const { size } = grids[grid], cell = [0, 0, 0];
        cell[ACROSS[axis]] = i;
        cell[UP[axis]] = j;
        for (const k of beside === 0 ? Array.from({ length: to - from + 1 }, (_, q) => from + q) : [from - beside, to + beside]) {
            if (k < 0 || k >= size[axis]) continue;
            cell[axis] = k;
            const at = (bases[grid] + (((axis * 2 + (up ? 0 : 1)) * size[2] + cell[2]) * size[1] + cell[1]) * size[0] + cell[0]) * 4;
            if (data[at + 2] === 0) data.set([n % perRow, Math.floor(n / perRow), 255], at);
        }
    });
    return { width, height, data };
}
