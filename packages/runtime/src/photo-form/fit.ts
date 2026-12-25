import { findDepths, rimless, type DepthMap, type Look } from "./depths";
import type { Outline } from "./hull";
import { matrixOf, type Lens } from "./lens";
import type { Loops } from "./loops";
import { eased, normalsOf, smoothed, spread, units, type Mesh, type Ring } from "./mesh";
import { seen, sightOf, type Sight } from "./raster";
import { movesOf } from "./solve";

export interface Near { other: number; weight: number }

/** A photo at the size it is worked at. */
export interface Sized extends Look, Outline {}

export interface Pull { pull: Float64Array; weight: Float64Array }

/** How far each vertex on the rim, as a photo sees it, is from that photo's outline: along its normal, in units. */
export function edgePulls(mesh: Mesh, normal: Float64Array, photos: readonly Sized[], sights: readonly Sight[], points: readonly Float64Array[], reach: number): Pull {
    const n = mesh.at.length / 3, pull = new Float64Array(n), weight = new Float64Array(n), votes = new Float64Array(n);
    photos.forEach(({ lens, inside, hidden }, v) => {
        const { width: W, height: H } = lens, { face } = sights[v], p = points[v], mask = inside.data;
        for (let y = 2; y < H - 2; y++) for (let x = 2; x < W - 2; x++) {
            const i = y * W + x, f = face[i];
            if (f < 0 || (face[i - 1] >= 0 && face[i + 1] >= 0 && face[i - W] >= 0 && face[i + W] >= 0)) continue;
            let near = 0, best = Infinity;
            for (let k = 0; k < 3; k++) { const q = mesh.index[f * 3 + k], d = (p[q * 3] - x - 0.5) ** 2 + (p[q * 3 + 1] - y - 0.5) ** 2; if (d < best) { best = d; near = q; } }
            const nx = normal[near * 3], ny = normal[near * 3 + 1], nz = normal[near * 3 + 2];
            let u = nx * lens.right[0] + ny * lens.right[1] + nz * lens.right[2], w = -(nx * lens.up[0] + ny * lens.up[1] + nz * lens.up[2]);
            const long = Math.hypot(u, w);
            if (long < 0.6) continue;
            u /= long; w /= long;
            const within = mask[i] > 0.5, way = within ? 1 : -1;
            for (let s = 0.25; s < reach; s += 0.5) {
                const a = Math.floor(x + 0.5 + u * s * way), b = Math.floor(y + 0.5 + w * s * way);
                if (a < 1 || b < 1 || a >= W - 1 || b >= H - 1) break;
                const j = b * W + a;
                if (hidden && hidden.data[j] > 0) break;
                if (mask[j] > 0.5 === within) continue;
                // The rim itself is half a pixel out from the middle of its last one.
                votes[near] += (((s - 0.25) * way - 0.5) * p[near * 3 + 2]) / lens.focal;
                weight[near]++;
                break;
            }
        }
    });
    for (let i = 0; i < n; i++) if (weight[i] > 0) { pull[i] = votes[i] / weight[i]; weight[i] = 1; }
    return { pull, weight };
}

/** Depths carried on past the surface's rim to where the outline still shows the subject, at most `far` pixels: a part is missing there, and it is looked for beside what is known. */
function grown({ depth, width }: Sight, inside: Float32Array, far: number): Float32Array {
    const out = depth.slice();
    let edge: number[] = [];
    for (let i = width; i < out.length - width; i++) if (out[i] < Infinity && [i - 1, i + 1, i - width, i + width].some((j) => out[j] === Infinity && inside[j] > 0.5)) edge.push(i);
    for (let k = 0; k < far && edge.length; k++) {
        const next: number[] = [];
        for (const i of edge) for (const j of [i - 1, i + 1, i - width, i + width]) if (j >= 0 && j < out.length && out[j] === Infinity && inside[j] > 0.5) { out[j] = out[i]; next.push(j); }
        edge = next;
    }
    return out;
}

/** `strict` leaves out what edges and flat places make doubtful. */
export interface DepthFit { reach: number; step: number; radius: number; small: number; large: number; strict?: boolean }

/** Every photo's depths near the surface as it is. */
export function depthsNear(loops: Loops, photos: readonly Sized[], near: readonly (readonly Near[])[], sights: readonly Sight[], unit: number, { reach, step, radius, small, large, strict }: DepthFit): DepthMap[] {
    const half = Math.round(reach / step);
    return photos.map((photo, v) => {
        const base = grown(sights[v], photo.inside.data, 24);
        const others = near[v].map(({ other, weight }) => ({ look: photos[other], weight, open: openTo(photo.lens, base, photos[other].lens, sights[other], 15 * unit) }));
        const q = Math.round(radius * 0.8);
        const map = findDepths(loops, photo, others, { base, first: -half, count: 2 * half + 1, step: step * unit, radius, small, large, doubt: strict, jump: 23 * unit });
        return strict ? rimless(map, q, (6 * q + 6) * unit) : map;
    });
}

/** 1 where what a photo sees is seen by another one too. */
function openTo(lens: Lens, base: Float32Array, other: Lens, theirs: Sight, slack: number): Float32Array {
    const out = new Float32Array(base.length), m = matrixOf(other), { eye, right, up, forward, focal, cx, cy } = lens;
    for (let i = 0; i < out.length; i++) {
        const d = base[i];
        if (d === Infinity) continue;
        const px = i % lens.width, a = (px + 0.5 - cx) / focal, b = (cy - (i - px) / lens.width - 0.5) / focal;
        const x = eye[0] + (forward[0] + right[0] * a + up[0] * b) * d, y = eye[1] + (forward[1] + right[1] * a + up[1] * b) * d, z = eye[2] + (forward[2] + right[2] * a + up[2] * b) * d;
        const w = m[8] * x + m[9] * y + m[10] * z + m[11], u = Math.floor((m[0] * x + m[1] * y + m[2] * z + m[3]) / w), q = Math.floor((m[4] * x + m[5] * y + m[6] * z + m[7]) / w);
        if (u < 0 || q < 0 || u >= theirs.width || q >= theirs.height) continue;
        if (w < theirs.depth[q * theirs.width + u] + slack && theirs.depth[q * theirs.width + u] < Infinity) out[i] = 1;
    }
    return out;
}

/** How far each vertex is from the depths found, along its normal, and how sure that is: twenty times more where two photos' depths agree. */
export function depthPulls(mesh: Mesh, normal: Float64Array, photos: readonly Sized[], near: readonly (readonly Near[])[], sights: readonly Sight[], points: readonly Float64Array[], maps: readonly DepthMap[], unit: number): Pull {
    const n = mesh.at.length / 3, pull = new Float64Array(n), weight = new Float64Array(n), ms = photos.map((p) => matrixOf(p.lens));
    photos.forEach(({ lens }, v) => {
        const p = points[v], { depth, sure } = maps[v];
        for (let i = 0; i < n; i++) {
            const x = Math.floor(p[i * 3]), y = Math.floor(p[i * 3 + 1]), deep = p[i * 3 + 2];
            if (x < 1 || y < 1 || x >= lens.width - 1 || y >= lens.height - 1) continue;
            const at = y * lens.width + x;
            if (sure[at] < 0.25 || deep > sights[v].depth[at] + 4.6 * unit) continue;
            const e = [lens.eye[0] - mesh.at[i * 3], lens.eye[1] - mesh.at[i * 3 + 1], lens.eye[2] - mesh.at[i * 3 + 2]], far = Math.hypot(e[0], e[1], e[2]);
            const c = (e[0] * normal[i * 3] + e[1] * normal[i * 3 + 1] + e[2] * normal[i * 3 + 2]) / far;
            if (c < 0.2) continue;
            const nearer = (sights[v].depth[at] < Infinity ? sights[v].depth[at] : deep) - depth[at], k = nearer / deep;
            const qx = mesh.at[i * 3] + e[0] * k, qy = mesh.at[i * 3 + 1] + e[1] * k, qz = mesh.at[i * 3 + 2] + e[2] * k;
            let same = false;
            for (const { other } of near[v]) {
                const m = ms[other], w = m[8] * qx + m[9] * qy + m[10] * qz + m[11], a = Math.floor((m[0] * qx + m[1] * qy + m[2] * qz + m[3]) / w), b = Math.floor((m[4] * qx + m[5] * qy + m[6] * qz + m[7]) / w), map = maps[other];
                if (a < 0 || b < 0 || a >= map.width || b >= map.height) continue;
                if (map.sure[b * map.width + a] > 0.1 && Math.abs(map.depth[b * map.width + a] - w) < 3 * unit) { same = true; break; }
            }
            const s = Math.min(1, (sure[at] - 0.25) / 0.4) * c * (same ? 1 : 0.05);
            pull[i] += s * nearer * c;
            weight[i] += s;
        }
    });
    for (let i = 0; i < n; i++) if (weight[i] > 0) pull[i] /= weight[i];
    return { pull, weight };
}

export interface FitStep extends DepthFit {
    /** How stiff the surface is, and how far off in pixels a depth may be before it loses its say. */
    stiff: number;
    far: number;
    /** Pixels looked for the outline, 0 for not at all. */
    edge: number;
    /** How often the normals are evened before vertices move along them. */
    even: number;
}

/** Where outlines and depths want each vertex, along its normal. */
export function pullsOf(loops: Loops, mesh: Mesh, normal: Float64Array, photos: readonly Sized[], near: readonly (readonly Near[])[], unit: number, step: DepthFit & { edge: number }): { edge: Pull; depth: Pull; maps: DepthMap[] } {
    const points = photos.map((p) => seen(mesh.at, p.lens)), sights = photos.map((p, v) => sightOf(mesh, p.lens, points[v])), maps = depthsNear(loops, photos, near, sights, unit, step);
    return { edge: edgePulls(mesh, normal, photos, sights, points, step.edge), depth: depthPulls(mesh, normal, photos, near, sights, points, maps, unit), maps };
}

/** One round: look, move, even out. */
export function fitOnce(loops: Loops, mesh: Mesh, ring: Ring, photos: readonly Sized[], near: readonly (readonly Near[])[], unit: number, step: FitStep): { mesh: Mesh } {
    let normal = normalsOf(mesh);
    const { edge, depth } = pullsOf(loops, mesh, normal, photos, near, unit, step);
    for (let k = 0; k < step.even; k++) normal = eased(normal, 3, ring, 0.5);
    units(normal);
    const by = movesOf(loops, ring, edge, depth, step.stiff, step.far * unit), at = mesh.at.slice();
    for (let i = 0; i < by.length; i++) for (let c = 0; c < 3; c++) at[i * 3 + c] += normal[i * 3 + c] * by[i];
    return { mesh: { at: smoothed(spread({ at, index: mesh.index }, ring, 3), ring, 1), index: mesh.index } };
}

/** How well the best placed photo sees each vertex: 0 not at all or edge on, 1 squarely. */
export function squareness(mesh: Mesh, normal: Float64Array, photos: readonly { lens: Lens }[], unit: number): Float64Array {
    const n = mesh.at.length / 3, out = new Float64Array(n);
    for (const { lens } of photos) {
        const p = seen(mesh.at, lens), { depth, width, height } = sightOf(mesh, lens, p);
        for (let i = 0; i < n; i++) {
            const x = Math.floor(p[i * 3]), y = Math.floor(p[i * 3 + 1]);
            if (x < 1 || y < 1 || x >= width - 1 || y >= height - 1) continue;
            const e = [lens.eye[0] - mesh.at[i * 3], lens.eye[1] - mesh.at[i * 3 + 1], lens.eye[2] - mesh.at[i * 3 + 2]];
            const c = (e[0] * normal[i * 3] + e[1] * normal[i * 3 + 1] + e[2] * normal[i * 3 + 2]) / Math.hypot(e[0], e[1], e[2]);
            if (c > out[i] && p[i * 3 + 2] < depth[y * width + x] + 5 * unit) out[i] = c;
        }
    }
    return out;
}
