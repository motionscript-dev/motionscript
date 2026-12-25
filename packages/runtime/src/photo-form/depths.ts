import { matrixOf, rayOf, type Lens } from "./lens";
import type { Loops } from "./loops";
import type { Plane } from "./plane";

/** A photo made ready for comparing. */
export interface Look {
    lens: Lens;
    pattern: Plane;
    /** How light it is, 0 to 255. */
    light: Plane;
    /** 1 on the subject and where nothing hides it. */
    inside: Plane;
}

export interface DepthMap {
    width: number;
    height: number;
    /** Before the lens; 0 where nothing was looked for. */
    depth: Float32Array;
    /** How alike the photos are there, 0 to 1; 0 where the answer is not to be used. */
    sure: Float32Array;
}

export interface DepthSearch {
    /** Where to look from, pixel by pixel, in depth before the lens; `Infinity` for nowhere. */
    base: Float32Array;
    /** Looks at `base + (first + k) * step` for `count` steps. */
    first: number;
    count: number;
    step: number;
    /** Nearest and furthest depth allowed. */
    from?: Float32Array;
    to?: Float32Array;
    /** Of the compared square, in pixels. */
    radius: number;
    /** What a change of depth by one step costs between two pixels, and any larger one. */
    small: number;
    large: number;
    /** Pixels whose `base` differs by more are not on one surface. */
    jump: number;
    /** Of the other photos, how many count, those most alike at each depth: what the rest shows there stands before it. Default all. */
    best?: number;
    /** Doubts depths that look as alike a pixel and a half further on: along an edge in the way the camera moved all do. */
    doubt?: boolean;
}

export interface Other {
    look: Look;
    weight: number;
    /** 1 where this other photo sees what the pixel shows. */
    open?: Float32Array;
}

/** How far a compared square may lie off its pixel, as a share of its radius. */
const SHIFT = 0.6;

/** As in the Rust loop. */
const SCALE = 2000;

/** Which depth each pixel of `look` has, by what the other photos show there: compared in squares, then agreed on with the pixels around (semi-global matching, Hirschmüller 2005). */
export function findDepths(loops: Loops, look: Look, others: readonly Other[], { base, first, count, step, from, to, radius, small, large, jump, best = 0, doubt = false }: DepthSearch): DepthMap {
    const { lens, pattern, light, inside } = look, W = lens.width, H = lens.height;
    const out: DepthMap = { width: W, height: H, depth: new Float32Array(W * H), sure: new Float32Array(W * H) };
    let x0 = W, x1 = -1, y0 = H, y1 = -1, used = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (inside.data[y * W + x] > 0.5 && base[y * W + x] < Infinity) { used++; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    if (used === 0 || others.length === 0) return out;
    const w = x1 - x0 + 1, h = y1 - y0 + 1, place = new Int32Array(w * h).fill(-1), whole = new Uint32Array(used), own = new Float32Array(w * h), shade = new Float32Array(w * h);
    for (let y = 0, u = 0; y < h; y++) for (let x = 0; x < w; x++) { const g = (y + y0) * W + x + x0; if (inside.data[g] > 0.5 && base[g] < Infinity) { whole[u] = g; own[y * w + x] = pattern.data[g]; shade[y * w + x] = light.data[g]; place[y * w + x] = u++; } }
    const picked = (list: Float32Array | undefined, none: number) => Float32Array.from(whole, (g) => (list ? list[g] : none));
    // In another photo a pixel's ray is a line.
    const lineIn = (other: Lens) => {
        const m = matrixOf(other), a = new Float32Array(used * 3 + 3), { eye } = lens;
        for (let i = 0; i < used; i++) {
            const g = whole[i], ray = rayOf(lens, (g % W) + 0.5, Math.floor(g / W) + 0.5);
            for (let r = 0; r < 3; r++) a[i * 3 + r] = m[r * 4] * ray[0] + m[r * 4 + 1] * ray[1] + m[r * 4 + 2] * ray[2];
        }
        for (let r = 0; r < 3; r++) a[used * 3 + r] = m[r * 4] * eye[0] + m[r * 4 + 1] * eye[1] + m[r * 4 + 2] * eye[2] + m[r * 4 + 3];
        return a;
    };
    // As many steps as move what is seen in the photo furthest off by a pixel and a half.
    const mid = whole[used >> 1], ray = rayOf(lens, (mid % W) + 0.5, Math.floor(mid / W) + 0.5);
    const moved = Math.max(...others.map(({ look: { lens: other } }) => {
        const [p, q] = [0, 100].map((k) => { const m = matrixOf(other), d = base[mid] + k * step, at = [0, 1, 2].map((c) => lens.eye[c] + ray[c] * d), [u, v, z] = [0, 4, 8].map((r) => m[r] * at[0] + m[r + 1] * at[1] + m[r + 2] * at[2] + m[r + 3]); return [u / z, v / z]; });
        return Math.hypot(p[0] - q[0], p[1] - q[1]) / 100;
    }));
    const apart = !doubt ? 0 : Math.max(1, Math.min(count >> 2, Math.round(1.5 / moved)));
    loops.with((room, wasm) => {
        const depth = room.blank(used * 4), sure = room.blank(used * 4);
        const head = [w, h, used, count, radius, Math.round(small * SCALE), Math.round(large * SCALE), others.length, room.put(place), room.put(own), room.put(picked(base, 0)), room.put(picked(from, -Infinity)), room.put(picked(to, Infinity)), depth, sure, room.put(shade), best, apart, Math.round(radius * SHIFT)];
        for (const { look: { lens: seen, pattern: { data } }, weight, open } of others) head.push(seen.width, seen.height, room.put(data), room.put(Float32Array.from(whole, (g) => (open ? weight * open[g] : weight))), room.put(lineIn(seen)));
        wasm.find_depths(room.put(Uint32Array.from(head)), room.put(Float32Array.of(first, step, Math.min(jump, 1e30))));
        const d = room.floats(depth, used), s = room.floats(sure, used);
        for (let u = 0; u < used; u++) { out.depth[whole[u]] = d[u]; out.sure[whole[u]] = s[u]; }
    });
    return out;
}

/** Leaves of each map only what another photo's map finds in the same place, within `far`; the rest keeps a twentieth of its say. */
export function checked(maps: readonly DepthMap[], lenses: readonly Lens[], near: readonly (readonly number[])[], far: number): Float32Array[] {
    return maps.map((map, v) => {
        const lens = lenses[v], sure = map.sure.slice(), others = near[v].map((o) => ({ map: maps[o], m: matrixOf(lenses[o]) }));
        for (let i = 0; i < sure.length; i++) {
            if (sure[i] === 0) continue;
            const x = i % map.width, y = (i - x) / map.width, ray = rayOf(lens, x + 0.5, y + 0.5), d = map.depth[i];
            const p = [lens.eye[0] + ray[0] * d, lens.eye[1] + ray[1] * d, lens.eye[2] + ray[2] * d];
            let same = false;
            for (const { map: other, m } of others) {
                const w = m[8] * p[0] + m[9] * p[1] + m[10] * p[2] + m[11], u = Math.floor((m[0] * p[0] + m[1] * p[1] + m[2] * p[2] + m[3]) / w), q = Math.floor((m[4] * p[0] + m[5] * p[1] + m[6] * p[2] + m[7]) / w);
                if (u < 0 || q < 0 || u >= other.width || q >= other.height) continue;
                const j = q * other.width + u;
                if (other.sure[j] > 0.1 && Math.abs(other.depth[j] - w) < far) { same = true; break; }
            }
            if (!same) sure[i] *= 0.05;
        }
        return sure;
    });
}

/**
 * Takes away what is within `r` pixels of a step in depth larger than `gap`: there a window sees both what stands before
 * and what lies behind, and gives the nearer one's depth past its edge.
 */
export function rimless({ width, height, depth, sure }: DepthMap, r: number, gap: number): DepthMap {
    const low = new Float32Array(depth.length), high = new Float32Array(depth.length), line = new Float32Array(Math.max(width, height));
    for (let i = 0; i < depth.length; i++) { const known = sure[i] > 0.1; low[i] = known ? depth[i] : Infinity; high[i] = known ? -depth[i] : Infinity; }
    for (const data of [low, high]) for (const [count, step, lines, next] of [[width, 1, height, width], [height, width, width, 1]]) for (let l = 0; l < lines; l++) {
        for (let i = 0; i < count; i++) line[i] = data[l * next + i * step];
        for (let i = 0; i < count; i++) { let m = Infinity; for (let k = Math.max(0, i - r); k <= Math.min(count - 1, i + r); k++) if (line[k] < m) m = line[k]; data[l * next + i * step] = m; }
    }
    return { width, height, depth, sure: sure.map((s, i) => (-high[i] - low[i] > gap ? 0 : s)) };
}
