/** Triangles; three numbers a vertex, three vertices a triangle, seen counter-clockwise from outside. */
export interface Mesh {
    at: Float64Array;
    index: Uint32Array;
}

/** Each vertex's neighbours, one after another. */
export interface Ring {
    start: Uint32Array;
    list: Uint32Array;
}

export function ringOf({ at, index }: Mesh): Ring {
    const n = at.length / 3, count = new Uint32Array(n + 1);
    for (let t = 0; t < index.length; t++) count[index[t] + 1] += 2;
    for (let v = 0; v < n; v++) count[v + 1] += count[v];
    const all = new Uint32Array(count[n]), next = count.slice(0, n);
    for (let t = 0; t < index.length; t += 3) for (let k = 0; k < 3; k++) {
        const v = index[t + k];
        all[next[v]++] = index[t + ((k + 1) % 3)];
        all[next[v]++] = index[t + ((k + 2) % 3)];
    }
    // Two triangles name each neighbour, so half of it is said twice.
    const start = new Uint32Array(n + 1), seen = new Int32Array(n).fill(-1);
    let end = 0;
    for (let v = 0; v < n; v++) {
        for (let k = count[v]; k < count[v + 1]; k++) if (seen[all[k]] !== v) { seen[all[k]] = v; all[end++] = all[k]; }
        start[v + 1] = end;
    }
    return { start, list: all.slice(0, end) };
}

/** Three numbers a vertex, each of length 1, by the triangles' areas. */
export function normalsOf({ at, index }: Mesh): Float64Array {
    const out = new Float64Array(at.length);
    for (let t = 0; t < index.length; t += 3) {
        const a = index[t] * 3, b = index[t + 1] * 3, c = index[t + 2] * 3;
        const ux = at[b] - at[a], uy = at[b + 1] - at[a + 1], uz = at[b + 2] - at[a + 2], vx = at[c] - at[a], vy = at[c + 1] - at[a + 1], vz = at[c + 2] - at[a + 2];
        const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
        out[a] += x; out[a + 1] += y; out[a + 2] += z;
        out[b] += x; out[b + 1] += y; out[b + 2] += z;
        out[c] += x; out[c + 1] += y; out[c + 2] += z;
    }
    return units(out);
}

export function units(v: Float64Array): Float64Array {
    for (let i = 0; i < v.length; i += 3) {
        const l = Math.sqrt(v[i] * v[i] + v[i + 1] * v[i + 1] + v[i + 2] * v[i + 2]) || 1;
        v[i] /= l; v[i + 1] /= l; v[i + 2] /= l;
    }
    return v;
}

/** `v` moved by `share` towards the mean of its neighbours, `width` numbers a vertex. */
export function eased(v: Float64Array, width: number, { start, list }: Ring, share: number): Float64Array {
    const out = new Float64Array(v.length);
    if (width === 1) {
        for (let i = 0; i < v.length; i++) {
            const from = start[i], to = start[i + 1];
            let sum = 0;
            for (let k = from; k < to; k++) sum += v[list[k]];
            out[i] = to > from ? v[i] + share * (sum / (to - from) - v[i]) : v[i];
        }
        return out;
    }
    for (let i = 0, p = 0; p < v.length; i++, p += 3) {
        const from = start[i], to = start[i + 1];
        let x = 0, y = 0, z = 0;
        for (let k = from; k < to; k++) { const q = list[k] * 3; x += v[q]; y += v[q + 1]; z += v[q + 2]; }
        const by = to > from ? 1 / (to - from) : 0;
        out[p] = by ? v[p] + share * (x * by - v[p]) : v[p];
        out[p + 1] = by ? v[p + 1] + share * (y * by - v[p + 1]) : v[p + 1];
        out[p + 2] = by ? v[p + 2] + share * (z * by - v[p + 2]) : v[p + 2];
    }
    return out;
}

/** Smooth without shrinking (Taubin 1995). */
export function smoothed(at: Float64Array, ring: Ring, times: number): Float64Array {
    let v = at;
    for (let k = 0; k < times; k++) v = eased(eased(v, 3, ring, 0.5), 3, ring, -0.53);
    return v;
}

/** Vertices spread evenly along the surface, its form left as it is. */
export function spread(mesh: Mesh, ring: Ring, times: number, share = 0.5): Float64Array {
    let { at } = mesh;
    for (let k = 0; k < times; k++) {
        const normal = normalsOf({ at, index: mesh.index }), to = eased(at, 3, ring, share);
        for (let p = 0; p < at.length; p += 3) {
            const out = (to[p] - at[p]) * normal[p] + (to[p + 1] - at[p + 1]) * normal[p + 1] + (to[p + 2] - at[p + 2]) * normal[p + 2];
            to[p] -= out * normal[p]; to[p + 1] -= out * normal[p + 1]; to[p + 2] -= out * normal[p + 2];
        }
        at = to;
    }
    return at;
}

/** A mean of what is known (`weight`) around each vertex, wider with `times`; and how much is known there. */
export function known(values: Float64Array, weight: ArrayLike<number>, ring: Ring, times: number): { mean: Float64Array; weight: Float64Array } {
    let sum = new Float64Array(values.length), all = Float64Array.from(weight);
    for (let i = 0; i < sum.length; i++) sum[i] = values[i] * weight[i];
    for (let k = 0; k < times; k++) { sum = eased(sum, 1, ring, 0.6) as Float64Array<ArrayBuffer>; all = eased(all, 1, ring, 0.6) as Float64Array<ArrayBuffer>; }
    for (let i = 0; i < sum.length; i++) sum[i] /= Math.max(all[i], 1e-7);
    return { mean: sum, weight: all };
}

/** Only its largest piece in one, or all pieces of at least `share` of that. */
export function largest({ at, index }: Mesh, share = 1): Mesh {
    const n = at.length / 3, root = new Uint32Array(n).map((_, i) => i);
    const find = (v: number) => { while (root[v] !== v) { root[v] = root[root[v]]; v = root[v]; } return v; };
    for (let t = 0; t < index.length; t += 3) {
        const a = find(index[t]), b = find(index[t + 1]), c = find(index[t + 2]), low = Math.min(a, b, c);
        root[a] = low; root[b] = low; root[c] = low;
    }
    const size = new Uint32Array(n);
    let most = 0;
    for (let v = 0; v < n; v++) most = Math.max(most, ++size[find(v)]);
    const to = new Int32Array(n).fill(-1);
    let count = 0;
    for (let v = 0; v < n; v++) if (size[find(v)] >= most * share) to[v] = count++;
    const out = new Float64Array(count * 3), kept: number[] = [];
    for (let v = 0; v < n; v++) if (to[v] >= 0) for (let c = 0; c < 3; c++) out[to[v] * 3 + c] = at[v * 3 + c];
    for (let t = 0; t < index.length; t += 3) if (to[index[t]] >= 0) kept.push(to[index[t]], to[index[t + 1]], to[index[t + 2]]);
    return { at: out, index: Uint32Array.from(kept) };
}

/** Every triangle in four. `also` are numbers of the vertices, one each, carried over. */
export function finer({ at, index }: Mesh, ...also: Float64Array[]): { mesh: Mesh; also: Float64Array[] } {
    const n = at.length / 3, middles = new Map<number, number>(), pairs: number[] = [], out = new Uint32Array(index.length * 4);
    const middle = (a: number, b: number) => {
        const key = a < b ? a * n + b : b * n + a;
        let m = middles.get(key);
        if (m === undefined) { m = n + pairs.length / 2; middles.set(key, m); pairs.push(a, b); }
        return m;
    };
    for (let t = 0; t < index.length; t += 3) {
        const a = index[t], b = index[t + 1], c = index[t + 2], ab = middle(a, b), bc = middle(b, c), ca = middle(c, a);
        out.set([a, ab, ca, b, bc, ab, c, ca, bc, ab, bc, ca], t * 4);
    }
    const count = n + pairs.length / 2, more = new Float64Array(count * 3);
    more.set(at);
    for (let k = 0; k < pairs.length; k += 2) for (let c = 0; c < 3; c++) more[(n + k / 2) * 3 + c] = (at[pairs[k] * 3 + c] + at[pairs[k + 1] * 3 + c]) / 2;
    return { mesh: { at: more, index: out }, also: also.map((v) => { const w = new Float64Array(count); w.set(v); for (let k = 0; k < pairs.length; k += 2) w[n + k / 2] = (v[pairs[k]] + v[pairs[k + 1]]) / 2; return w; }) };
}
