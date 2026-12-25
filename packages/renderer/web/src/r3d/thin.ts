import type { MeshToWear, RawWorn } from "./modeler";

/**
 * `raw` without the new vertices whose wear is what lies between the others anyway: along a straight edge it takes long
 * strips, not a row of small triangles. Self-contained, as the worker gets it as text.
 */
export function thinned({ positions, indices: whole }: Pick<MeshToWear, "positions" | "indices">, raw: RawWorn): RawWorn {
    /** How far off the wear may be, in widths, and below what nothing is painted (exact as a float too). */
    const OFF = 0.06, NONE = -0.125;
    const own = positions.length / 3, count = own + raw.added.length / 3;
    if (count === own) return raw;
    const place = new Float64Array(count * 3);
    place.set(positions);
    place.set(raw.added, own * 3);
    // As `within.rs`' `near`.
    const near = Float32Array.from(raw.wear, (bend) => Math.max(NONE, bend > 0.2 ? (bend - 0.2) / 0.55 : 3 * bend - 0.6));

    // Corners at one place are one point, or a seam would open.
    const point = new Uint32Array(count), points: number[] = [], seen = new Map<string, number>();
    for (let c = 0; c < count; c++) {
        const key = `${place[c * 3]},${place[c * 3 + 1]},${place[c * 3 + 2]}`;
        let p = seen.get(key);
        if (p === undefined) seen.set(key, (p = points.push(c) - 1));
        point[c] = p;
    }
    seen.clear();
    /** The points of the mesh's own a point lies between: itself, two on a side, three inside. */
    const between = new Int32Array(points.length * 3).fill(-1);
    for (let c = 0; c < own; c++) between[point[c] * 3] = point[c];
    for (let i = 0; i < count - own; i++) {
        const p = point[own + i];
        if (points[p] < own || between[p * 3] >= 0) continue;
        for (let k = 0, n = 0; k < 3; k++) if (raw.shares[i * 3 + k] !== 0) between[p * 3 + n++] = point[raw.between[i * 3 + k]];
    }
    const within = (u: number, v: number) => {
        for (let k = 0; k < 3; k++) {
            const a = between[u * 3 + k];
            if (a >= 0 && a !== between[v * 3] && a !== between[v * 3 + 1] && a !== between[v * 3 + 2]) return false;
        }
        return true;
    };

    const tris = raw.indices.slice(), faces = tris.length / 3, of = new Uint32Array(faces);
    const alive = new Uint8Array(faces).fill(1);
    /** The two axes each triangle of the mesh is seen by, and which way round it is then. */
    const axis = new Uint8Array(raw.ends.length), turn = new Float64Array(raw.ends.length);
    for (let t = 0, f = 0; t < raw.ends.length; t++) {
        for (; f < raw.ends[t]; f++) of[f] = t;
        const [a, b, c] = [whole[t * 3] * 3, whole[t * 3 + 1] * 3, whole[t * 3 + 2] * 3];
        const u = [0, 1, 2].map((k) => place[b + k] - place[a + k]), v = [0, 1, 2].map((k) => place[c + k] - place[a + k]);
        const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
        const k = Math.abs(n[0]) >= Math.abs(n[1]) && Math.abs(n[0]) >= Math.abs(n[2]) ? 0 : Math.abs(n[1]) >= Math.abs(n[2]) ? 1 : 2;
        axis[t] = k;
        turn[t] = Math.sign(n[k]);
    }
    const area = (t: number, a: number, b: number, c: number) => {
        const x = (axis[t] + 1) % 3, y = (axis[t] + 2) % 3;
        const ax = place[a * 3 + x], ay = place[a * 3 + y];
        return turn[t] * ((place[b * 3 + x] - ax) * (place[c * 3 + y] - ay) - (place[b * 3 + y] - ay) * (place[c * 3 + x] - ax));
    };
    const far = (a: number, b: number) => (place[a * 3] - place[b * 3]) ** 2 + (place[a * 3 + 1] - place[b * 3 + 1]) ** 2 + (place[a * 3 + 2] - place[b * 3 + 2]) ** 2;

    /** The corners that went, by the triangle they lie in now, as lists. */
    const first = new Int32Array(faces).fill(-1), next: number[] = [], gone: number[] = [];
    const kept = new Uint32Array(faces);
    const start = new Uint32Array(points.length + 1), at = start.slice(), locked = new Uint8Array(points.length), went = locked.slice();
    const around = new Uint32Array(tris.length);
    /** What there is still, and what may still go. */
    let there = Uint32Array.from({ length: faces }, (_, f) => f), may = Uint32Array.from(points.keys()).filter((p) => points[p] >= own);
    const left: number[] = [], made: number[] = [], lost: number[] = [], tried: number[] = [];
    /** `left` and `made`: the triangles there are still when v goes to where u is, and their corners. How well they are shaped, 0 if it can't. */
    const moved = (here: Uint32Array, v: number, u: number): number => {
        left.length = made.length = 0;
        let least = Infinity;
        for (let n = 0; n < here.length; n++) {
            const i = here[n] * 3, t = of[here[n]];
            if (point[tris[i]] === u || point[tris[i + 1]] === u || point[tris[i + 2]] === u) continue;
            // Each triangle of the mesh keeps its outline: all that have v have a side from there to u.
            let to = -1;
            for (let m = 0; m < here.length && to < 0; m++) if (of[here[m]] === t) for (let j = here[m] * 3; j < here[m] * 3 + 3; j++) if (point[tris[j]] === u) to = tris[j];
            if (to < 0) return 0;
            const a = point[tris[i]] === v ? to : tris[i], b = point[tris[i + 1]] === v ? to : tris[i + 1], c = point[tris[i + 2]] === v ? to : tris[i + 2];
            const shape = area(t, a, b, c) / Math.max(far(a, b), far(b, c), far(c, a));
            // No thinner than a strip along an edge may have to be.
            if (!(shape > 1e-4)) return 0;
            least = Math.min(least, shape);
            left.push(here[n]);
            made.push(a, b, c);
        }
        return least;
    };
    /** Which of `made` has a corner that went, and by `p` and `q` where in it. */
    let p = 0, q = 0;
    const holder = (t: number, c: number): number => {
        let inside = -0.01, found = -1;
        for (let j = 0; j < left.length; j++) {
            if (of[left[j]] !== t) continue;
            const x = made[j * 3], y = made[j * 3 + 1], z = made[j * 3 + 2], all = area(t, x, y, z), a = area(t, c, y, z) / all, b = area(t, x, c, z) / all;
            const deep = Math.min(a, b, 1 - a - b);
            if (deep > inside) {
                inside = deep;
                found = j;
                p = a;
                q = b;
            }
        }
        return found;
    };
    /** By how much the wear there, by `p` and `q`, is not that of the corner. */
    const off = (j: number, c: number): number => {
        const x = made[j * 3] * 2, y = made[j * 3 + 1] * 2, z = made[j * 3 + 2] * 2, r = 1 - p - q;
        return Math.max(Math.abs(near[x] * p + near[y] * q + near[z] * r - near[c * 2]), Math.abs(near[x + 1] * p + near[y + 1] * q + near[z + 1] * r - near[c * 2 + 1]));
    };
    for (let pass = 0; pass < 40; pass++) {
        there = there.filter((f) => alive[f] === 1);
        may = may.filter((p) => !went[p]);
        start.fill(0);
        for (const f of there) for (let k = f * 3; k < f * 3 + 3; k++) start[point[tris[k]] + 1]++;
        for (let p = 0; p < points.length; p++) start[p + 1] += start[p];
        at.set(start);
        for (const f of there) for (let k = f * 3; k < f * 3 + 3; k++) around[at[point[tris[k]]]++] = f;
        locked.fill(0);
        let fewer = 0;
        for (const v of may) {
            if (locked[v] || start[v] === start[v + 1]) continue;
            const here = around.subarray(start[v], start[v + 1]);
            // Amid what isn't painted at all, those around it say enough.
            let blank = true;
            for (let i = 0; i < here.length && blank; i++) for (let k = here[i] * 3; k < here[i] * 3 + 3; k++) blank &&= near[tris[k] * 2] === NONE && near[tris[k] * 2 + 1] === NONE;
            lost.length = tried.length = 0;
            for (let i = 0; i < here.length; i++) {
                const f = here[i];
                if (!blank) for (let k = f * 3; k < f * 3 + 3; k++) if (point[tris[k]] === v) lost.push(f, tris[k]);
                for (let j = first[f]; j >= 0; j = next[j]) lost.push(f, gone[j]);
            }
            for (let i = 0; i < here.length; i++) for (let k = here[i] * 3; k < here[i] * 3 + 3; k++) {
                const u = point[tris[k]];
                if (u === v || locked[u] || tried.includes(u) || !within(u, v)) continue;
                const least = moved(here, v, u);
                if (least > 0) tried.push(u, least);
            }
            // The one that leaves the best shaped triangles, of those that say the same.
            let best = -1;
            while (best < 0 && tried.length > 0) {
                let k = 0;
                for (let i = 2; i < tried.length; i += 2) if (tried[i + 1] > tried[k + 1]) k = i;
                const u = tried[k];
                tried.splice(k, 2);
                moved(here, v, u);
                let fits = true;
                for (let i = 0; i < lost.length && fits; i += 2) {
                    const c = lost[i + 1], j = holder(of[lost[i]], c);
                    if (j < 0) { fits = false; break; }
                    fits = off(j, c) < OFF;
                }
                if (fits) best = u;
            }
            if (best < 0) continue;
            went[v] = 1;
            fewer++;
            for (let i = 0; i < here.length; i++) {
                const f = here[i];
                for (let k = f * 3; k < f * 3 + 3; k++) locked[point[tris[k]]] = 1;
                alive[f] = 0;
                first[f] = -1;
            }
            for (let j = 0; j < left.length; j++) {
                alive[left[j]] = 1;
                kept[left[j]] = 0;
                for (let k = 0; k < 3; k++) tris[left[j] * 3 + k] = made[j * 3 + k];
            }
            for (let i = 0; i < lost.length; i += 2) {
                const c = lost[i + 1], j = holder(of[lost[i]], c), f = left[j];
                // A few along a strip will do, once it says the same as they do.
                if (++kept[f] > 24 && kept[f] % 4 !== 0 && off(j, c) < OFF / 2) continue;
                next.push(first[f]);
                first[f] = gone.push(c) - 1;
            }
        }
        if (fewer * 100 < may.length) break;
    }

    // What is left, in the order it was.
    const to = new Int32Array(count).fill(-1), added: number[] = [], shares: number[] = [], among: number[] = [], wear = Array.from(raw.wear.subarray(0, own * 2)), indices: number[] = [];
    const ends = new Uint32Array(raw.ends.length);
    for (let f = 0; f < faces; f++) {
        if (alive[f]) for (let k = 0; k < 3; k++) {
            const c = tris[f * 3 + k];
            if (c >= own && to[c] < 0) {
                const i = c - own;
                to[c] = own + added.length / 3;
                for (let j = 0; j < 3; j++) {
                    added.push(raw.added[i * 3 + j]);
                    among.push(raw.between[i * 3 + j]);
                    shares.push(raw.shares[i * 3 + j]);
                }
                wear.push(raw.wear[c * 2], raw.wear[c * 2 + 1]);
            }
            indices.push(c < own ? c : to[c]);
        }
        ends[of[f]] = indices.length / 3;
    }
    for (let t = 1; t < ends.length; t++) ends[t] = Math.max(ends[t], ends[t - 1]);
    return { added: Float32Array.from(added), between: Uint32Array.from(among), shares: Float32Array.from(shares), indices: Uint32Array.from(indices), ends, wear: Float32Array.from(wear), full: raw.full };
}
