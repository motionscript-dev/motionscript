import { applyMatrix4, type Matrix4 } from "@motionscript/core";
import { faceNormal } from "./raster";

/** One mesh of the model as it was given. */
export interface WrapPiece {
    /** What it is called in a report. */
    name: string;
    position: ArrayLike<number>;
    normal?: ArrayLike<number>;
    index?: ArrayLike<number>;
    /** Its own places in a picture, 2 numbers a vertex, each spot of the picture used once. */
    uv?: ArrayLike<number>;
    /** Where the places of several meshes in it are each in a picture of their own: the first triangle of each. Known to fit, unlike `uv` alone. */
    sheets?: readonly number[];
    parts?: readonly { readonly name: string; readonly start: number; readonly count: number }[];
    /** From its own space to the world. */
    world: Matrix4;
    /** The named parts that take the photos, `""` for what has no name. Default all; `null` is a mesh that only hides others. */
    take?: ReadonlySet<string> | null;
}

/** All pieces as one list of triangles in the world, none with a side longer than `longest`. */
export interface WrapSurface {
    /** World places, normals, and the place in the piece's own space, 3 numbers a vertex. */
    at: Float32Array;
    normal: Float32Array;
    own: Float32Array;
    /** 2 numbers a vertex, 0 where a piece has none. */
    uv: Float32Array;
    index: Uint32Array;
    /** Of each triangle: its place in {@link kinds}, and whether it takes the photos. */
    kind: Uint16Array;
    /** Of each triangle: which of its piece's `sheets` it is on. */
    sheet: Uint16Array;
    takes: Uint8Array;
    kinds: { piece: number; part: string }[];
    /** World units to one of each piece's own. */
    scales: number[];
    size: number;
    min: [number, number, number];
    max: [number, number, number];
}

export function surfaceOf(pieces: readonly WrapPiece[], share = 1 / 160): WrapSurface {
    const at: number[] = [], normal: number[] = [], own: number[] = [], uv: number[] = [], index: number[] = [], kind: number[] = [], sheet: number[] = [];
    const kinds: WrapSurface["kinds"] = [], scales: number[] = [], takes: boolean[] = [];
    const min: [number, number, number] = [Infinity, Infinity, Infinity], max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    pieces.forEach((piece, p) => {
        const { position, world } = piece, count = Math.floor(position.length / 3), base = at.length / 3;
        const given = piece.index ?? Uint32Array.from({ length: count }, (_, i) => i);
        scales.push(Math.cbrt(Math.abs(determinant(world))) || 1);
        for (let v = 0; v < count; v++) {
            const q = applyMatrix4(world, { x: position[v * 3], y: position[v * 3 + 1], z: position[v * 3 + 2] });
            at.push(q.x, q.y, q.z);
            own.push(position[v * 3], position[v * 3 + 1], position[v * 3 + 2]);
            uv.push(piece.uv?.[v * 2] ?? 0, piece.uv?.[v * 2 + 1] ?? 0);
            [q.x, q.y, q.z].forEach((c, k) => { if (c < min[k]) min[k] = c; if (c > max[k]) max[k] = c; });
        }
        const turned = piece.normal && piece.normal.length >= count * 3 ? turn(piece.normal, count, world) : null;
        const first = kinds.length, known = new Map<string, number>();
        const kindOf = (name: string) => {
            if (!known.has(name)) {
                known.set(name, first + known.size);
                kinds.push({ piece: p, part: name });
                takes.push(piece.take === undefined || (piece.take !== null && piece.take.has(name)));
            }
            return known.get(name)!;
        };
        const names = new Array<string>(Math.floor(given.length / 3)).fill("");
        for (const run of piece.parts ?? []) names.fill(run.name, Math.floor(run.start / 3), Math.floor((run.start + run.count) / 3));
        const from = index.length;
        let on = 0;
        for (let t = 0; t * 3 + 2 < given.length; t++) {
            index.push(base + given[t * 3], base + given[t * 3 + 1], base + given[t * 3 + 2]);
            kind.push(kindOf(names[t]));
            while (piece.sheets && on + 1 < piece.sheets.length && t >= piece.sheets[on + 1]) on++;
            sheet.push(on);
        }
        if (turned) for (const n of turned) normal.push(n);
        else {
            const sums = new Float64Array(count * 3);
            for (let i = from; i < index.length; i += 3) {
                const n = faceNormal(at, index[i], index[i + 1], index[i + 2]);
                for (let c = 0; c < 3; c++) for (let k = 0; k < 3; k++) sums[(index[i + c] - base) * 3 + k] += n[k];
            }
            for (let v = 0; v < count; v++) {
                const l = Math.hypot(sums[v * 3], sums[v * 3 + 1], sums[v * 3 + 2]) || 1;
                normal.push(sums[v * 3] / l, sums[v * 3 + 1] / l, sums[v * 3 + 2] / l);
            }
        }
    });
    const size = Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
    const cut = split({ at, normal, own, uv, index, kind, sheet }, size * share);
    return {
        at: Float32Array.from(at), normal: Float32Array.from(normal), own: Float32Array.from(own), uv: Float32Array.from(uv), index: Uint32Array.from(cut.index), kind: Uint16Array.from(cut.kind), sheet: Uint16Array.from(cut.sheet),
        takes: Uint8Array.from(cut.kind, (k) => Number(takes[k])), kinds, scales, size, min, max,
    };
}

const determinant = (m: Matrix4) => m[0] * (m[5] * m[10] - m[6] * m[9]) - m[4] * (m[1] * m[10] - m[2] * m[9]) + m[8] * (m[1] * m[6] - m[2] * m[5]);

function turn(normal: ArrayLike<number>, count: number, m: Matrix4): Float32Array {
    const cof = [m[5] * m[10] - m[6] * m[9], m[6] * m[8] - m[4] * m[10], m[4] * m[9] - m[5] * m[8], m[2] * m[9] - m[1] * m[10], m[0] * m[10] - m[2] * m[8], m[1] * m[8] - m[0] * m[9], m[1] * m[6] - m[2] * m[5], m[2] * m[4] - m[0] * m[6], m[0] * m[5] - m[1] * m[4]];
    const way = determinant(m) < 0 ? -1 : 1, out = new Float32Array(count * 3);
    for (let v = 0; v < count * 3; v += 3) {
        const [x, y, z] = [normal[v], normal[v + 1], normal[v + 2]];
        const n = [cof[0] * x + cof[3] * y + cof[6] * z, cof[1] * x + cof[4] * y + cof[7] * z, cof[2] * x + cof[5] * y + cof[8] * z];
        // The columns above are those of the cofactors, which turn a normal as the matrix turns its face.
        const l = (Math.hypot(n[0], n[1], n[2]) || 1) * way;
        out[v] = n[0] / l; out[v + 1] = n[1] / l; out[v + 2] = n[2] / l;
    }
    return out;
}

/** Halves every side longer than `longest`, on both of its triangles alike, until there is none: adds the vertices, and answers with the triangles. */
function split({ at, normal, own, uv, ...given }: { at: number[]; normal: number[]; own: number[]; uv: number[]; index: number[]; kind: number[]; sheet: number[] }, longest: number): { index: number[]; kind: number[]; sheet: number[] } {
    let mesh = given;
    const most = longest * longest;
    for (let round = 0; round < 12; round++) {
        const middles = new Map<number, number>(), index: number[] = [], kind: number[] = [], sheet: number[] = [];
        const middle = (a: number, b: number): number => {
            const d = (at[a * 3] - at[b * 3]) ** 2 + (at[a * 3 + 1] - at[b * 3 + 1]) ** 2 + (at[a * 3 + 2] - at[b * 3 + 2]) ** 2;
            if (!(d > most)) return -1;
            const key = a < b ? a * 2 ** 26 + b : b * 2 ** 26 + a, known = middles.get(key);
            if (known !== undefined) return known;
            const v = at.length / 3;
            for (let k = 0; k < 3; k++) {
                at.push((at[a * 3 + k] + at[b * 3 + k]) / 2);
                own.push((own[a * 3 + k] + own[b * 3 + k]) / 2);
            }
            uv.push((uv[a * 2] + uv[b * 2]) / 2, (uv[a * 2 + 1] + uv[b * 2 + 1]) / 2);
            const n = [0, 1, 2].map((k) => normal[a * 3 + k] + normal[b * 3 + k]), l = Math.hypot(n[0], n[1], n[2]) || 1;
            normal.push(n[0] / l, n[1] / l, n[2] / l);
            middles.set(key, v);
            return v;
        };
        for (let t = 0; t < mesh.index.length; t += 3) {
            const v = [mesh.index[t], mesh.index[t + 1], mesh.index[t + 2]], m = [middle(v[0], v[1]), middle(v[1], v[2]), middle(v[2], v[0])];
            const cut = m.filter((x) => x >= 0).length, add = (a: number, b: number, c: number) => { index.push(a, b, c); kind.push(mesh.kind[t / 3]); sheet.push(mesh.sheet[t / 3]); };
            if (cut === 0) add(v[0], v[1], v[2]);
            else if (cut === 3) { add(v[0], m[0], m[2]); add(v[1], m[1], m[0]); add(v[2], m[2], m[1]); add(m[0], m[1], m[2]); }
            else {
                // Turned so that the first side is cut, and of two the last is whole.
                const s = cut === 1 ? m.findIndex((x) => x >= 0) : (m.findIndex((x) => x < 0) + 1) % 3;
                const [a, b, c] = [v[s], v[(s + 1) % 3], v[(s + 2) % 3]], ab = m[s], bc = m[(s + 1) % 3];
                if (cut === 1) { add(a, ab, c); add(ab, b, c); } else { add(a, ab, c); add(ab, b, bc); add(ab, bc, c); }
            }
        }
        const done = middles.size === 0;
        mesh = { index, kind, sheet };
        if (done) break;
    }
    return mesh;
}

/** Which vertices are beside each other on one smooth stretch of the surface: across no hard edge, and as one where the mesh has two in a place. */
export interface Neighbours {
    /** The vertex that stands for each. */
    same: Uint32Array;
    start: Uint32Array;
    list: Uint32Array;
    /** Those that stand for themselves. */
    own: Uint32Array;
}

export function neighboursOf({ at, normal, index, size, kind }: WrapSurface): Neighbours {
    const count = at.length / 3, same = Uint32Array.from({ length: count }, (_, i) => i), grain = size * 1e-6;
    const alike = (a: number, b: number, least: number) => normal[a * 3] * normal[b * 3] + normal[a * 3 + 1] * normal[b * 3 + 1] + normal[a * 3 + 2] * normal[b * 3 + 2] > least;
    const kindAt = new Uint16Array(count);
    for (let i = 0; i < index.length; i++) kindAt[index[i]] = kind[Math.floor(i / 3)] + 1;
    // Those that stand for a place, in chains by a number made of where it is.
    const heads = new Map<number, number>(), after = new Int32Array(count).fill(-1);
    const near = (a: number, b: number) => Math.abs(at[a * 3] - at[b * 3]) + Math.abs(at[a * 3 + 1] - at[b * 3 + 1]) + Math.abs(at[a * 3 + 2] - at[b * 3 + 2]) < grain * 2;
    for (let v = 0; v < count; v++) {
        const [x, y, z] = [Math.round(at[v * 3] / grain), Math.round(at[v * 3 + 1] / grain), Math.round(at[v * 3 + 2] / grain)];
        const key = Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791);
        let w = heads.get(key) ?? -1;
        while (w >= 0 && !(kindAt[w] === kindAt[v] && near(v, w) && alike(v, w, 0.8))) w = after[w];
        if (w >= 0) { same[v] = w; continue; }
        after[v] = heads.get(key) ?? -1;
        heads.set(key, v);
    }
    const pairs = (visit: (a: number, b: number) => void) => {
        for (let t = 0; t < index.length; t += 3) for (let c = 0; c < 3; c++) {
            const a = same[index[t + c]], b = same[index[t + ((c + 1) % 3)]];
            if (a !== b && alike(a, b, 0.7)) { visit(a, b); visit(b, a); }
        }
    };
    const room = new Uint32Array(count + 1);
    pairs((a) => { room[a + 1]++; });
    for (let v = 0; v < count; v++) room[v + 1] += room[v];
    const next = room.slice(), twice = new Uint32Array(room[count]);
    pairs((a, b) => { twice[next[a]++] = b; });
    // An edge has two triangles, so most are there twice.
    const start = new Uint32Array(count + 1), list = new Uint32Array(twice.length);
    let end = 0;
    for (let v = 0; v < count; v++) {
        for (let i = room[v]; i < room[v + 1]; i++) {
            let known = false;
            for (let k = start[v]; k < end && !known; k++) known = list[k] === twice[i];
            if (!known) list[end++] = twice[i];
        }
        start[v + 1] = end;
    }
    return { same, start, list: list.slice(0, end), own: Uint32Array.from(same.keys()).filter((v) => same[v] === v) };
}

/** How often to {@link smooth} for it to reach `far`. */
export function timesFor({ at }: WrapSurface, { start, list, own }: Neighbours, far: number): number {
    let sum = 0, n = 0;
    for (let k = 0; k < own.length; k += 17) {
        const v = own[k];
        for (let i = start[v]; i < start[v + 1]; i++, n++) sum += Math.hypot(at[v * 3] - at[list[i] * 3], at[v * 3 + 1] - at[list[i] * 3 + 1], at[v * 3 + 2] - at[list[i] * 3 + 2]);
    }
    return Math.min(40, Math.max(2, Math.round(2 * (far / (sum / (n || 1) || 1)) ** 2)));
}

/** Each of the `width` numbers of a vertex half replaced by the mean of its neighbours', `times` over. */
export function smooth(values: Float32Array, width: number, { same, start, list, own }: Neighbours, times: number): Float32Array {
    let from = values, to: Float32Array = new Float32Array(values.length);
    for (let n = 0; n < times; n++) {
        for (const v of own) {
            const a = start[v], b = start[v + 1];
            for (let k = 0; k < width; k++) {
                let sum = 0;
                for (let i = a; i < b; i++) sum += from[list[i] * width + k];
                to[v * width + k] = b > a ? (from[v * width + k] + sum / (b - a)) / 2 : from[v * width + k];
            }
        }
        [from, to] = [to, from === values ? new Float32Array(values.length) : from];
    }
    const out = from === values ? values.slice() : from;
    for (let v = 0; v < same.length; v++) if (same[v] !== v) for (let k = 0; k < width; k++) out[v * width + k] = out[same[v] * width + k];
    return out;
}
