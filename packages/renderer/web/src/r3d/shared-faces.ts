// Solids that share a face: where two lie in one plane and look the same way, which of them is in front changes from
// pixel to pixel, and the picture flickers. No depth buffer can settle it, so it is told, with both names.

import {
    applyMatrix4, identity4, multiply4, placedMatrix, resolveCameraPlacement, solidOf, transformBox3, transformMatrix4,
    type BufferGeometry3D, type Box3, type Material3D, type Matrix4, type RenderIssue, type Scene3D, type Solid, type Vector3,
} from "@motionscript/core";

type V = readonly [number, number, number];
type P = readonly [number, number];
type Tri = readonly [V, V, V];

/** What lies in one plane of a solid, in its own space. */
interface Flat { normal: V; tris: readonly Tri[]; area: number }
interface Placed { solid: Solid; node: string; world: Matrix4; material: Material3D; parts: boolean }
interface Standing extends Placed { looks: string; box: Box3; clear: boolean; flats?: readonly Flat[] }
interface Pair { a: Standing; b: Standing; normal: V; at: readonly V[]; area: number }

export type SolidMesher = (solid: Solid) => BufferGeometry3D | null;

/** More solids than this aren't compared in every frame of a preview. */
const MOST = 1500;
/** A face of more triangles is no flat side that someone laid on another. */
const MOST_TRIS = 600;
/** Of a scene that moves, one in so many frames is compared. */
const EVERY = 8;
/** Pairs told at once. */
const TOLD = 8;

const sub = (a: V, b: V): V => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const along = (a: V, d: V, by: number): V => [a[0] + d[0] * by, a[1] + d[1] * by, a[2] + d[2] * by];
const placed = (m: Matrix4, v: V): V => { const p = applyMatrix4(m, { x: v[0], y: v[1], z: v[2] }); return [p.x, p.y, p.z]; };
const from = (v: Vector3): V => [v.x, v.y, v.z];
const touch = (a: Box3, b: Box3) => (["x", "y", "z"] as const).every((k) => a.min[k] <= b.max[k] && b.min[k] <= a.max[k]);

/** Through `m`, still facing out where that mirrors. */
function through(m: Matrix4, { tris }: Flat): Flat {
    const out = dot(cross([m[0], m[1], m[2]], [m[4], m[5], m[6]]), [m[8], m[9], m[10]]) > 0;
    return flatOf(tris.map(([a, b, c]) => (out ? [a, b, c] : [a, c, b]).map((p) => placed(m, p as V)) as unknown as Tri));
}

const ofMesh = new WeakMap<BufferGeometry3D, readonly Flat[]>();
const ofPlain = new WeakMap<Solid, readonly Flat[]>();

function fan(points: readonly V[]): Tri[] {
    return points.slice(2).map((p, i) => [points[0], points[i + 1], p] as const);
}

function flatOf(tris: readonly Tri[]): Flat {
    let sum: V = [0, 0, 0];
    for (const [a, b, c] of tris) sum = along(sum, cross(sub(b, a), sub(c, a)), 1);
    const twice = Math.hypot(...sum) || 1;
    return { normal: [sum[0] / twice, sum[1] / twice, sum[2] / twice], tris, area: twice / 2 };
}

/** The flat sides of the shapes that are laid on each other most, without the modeler. */
function plainFlats(solid: Solid): readonly Flat[] | null {
    const plain = solid.plain();
    if (!plain) return null;
    let flats = ofPlain.get(solid);
    if (flats) return flats;
    const s = plain.shape, sides: V[][] = [];
    if (s.op === "box") {
        const half = s.size.map((v) => v / 2);
        for (let axis = 0; axis < 3; axis++) {
            const [u, v] = [(axis + 1) % 3, (axis + 2) % 3], [du, dv] = [half[u] - s.cornerRadius, half[v] - s.cornerRadius];
            if (!(du > 0 && dv > 0)) continue;
            for (const sign of [1, -1]) {
                sides.push([[1, 1], [-1, 1], [-1, -1], [1, -1]].map(([i, j]) => {
                    const p: [number, number, number] = [0, 0, 0];
                    [p[axis], p[u], p[v]] = [sign * half[axis], i * du * sign, j * dv];
                    return p;
                }));
            }
        }
    } else if (s.op === "cylinder" && s.capped && s.turn[1] - s.turn[0] >= 2 * Math.PI - 1e-6) {
        for (const [r, sign] of [[s.top, 1], [s.bottom, -1]]) {
            if (r > 0) sides.push(Array.from({ length: s.segments[0] }, (_, i) => { const a = (i / s.segments[0]) * 2 * Math.PI; return [r * Math.sin(a) * sign, (sign * s.height) / 2, r * Math.cos(a)] as const; }));
        }
    }
    const at = placedMatrix(plain.places) ?? identity4();
    flats = sides.map((side) => through(at, flatOf(fan(side))));
    ofPlain.set(solid, flats);
    return flats;
}

function meshFlats(mesh: BufferGeometry3D): readonly Flat[] {
    let flats = ofMesh.get(mesh);
    if (flats) return flats;
    const { position: p, index } = mesh, n = index ? index.length : p.length / 3;
    const planes = new Map<string, { tris: Tri[]; area: number }>();
    let reach = 0, whole = 0;
    for (let i = 0; i < p.length; i++) reach = Math.max(reach, Math.abs(p[i]));
    const corner = (i: number): V => { const v = 3 * (index ? index[i] : i); return [p[v], p[v + 1], p[v + 2]]; };
    for (let i = 0; i + 2 < n; i += 3) {
        const t: Tri = [corner(i), corner(i + 1), corner(i + 2)], c = cross(sub(t[1], t[0]), sub(t[2], t[0])), twice = Math.hypot(...c);
        if (!(twice > 0)) continue;
        whole += twice / 2;
        const key = `${c.map((v) => Math.round((v / twice) * 500)).join()},${Math.round((dot(c, t[0]) / twice / reach) * 5000)}`;
        const of = planes.get(key);
        if (of) { of.tris.push(t); of.area += twice / 2; } else planes.set(key, { tris: [t], area: twice / 2 });
    }
    flats = [...planes.values()].filter((f) => f.area > whole * 0.004 && f.tris.length <= MOST_TRIS).map((f) => flatOf(f.tris));
    ofMesh.set(mesh, flats);
    return flats;
}

/** What two triangles have in common, by cutting one at the sides of the other. */
function common(a: readonly P[], b: readonly P[]): P[] {
    const turn = (o: P, p: P, q: P) => (p[0] - o[0]) * (q[1] - o[1]) - (p[1] - o[1]) * (q[0] - o[0]);
    const way = turn(b[0], b[1], b[2]) < 0 ? -1 : 1;
    let out: P[] = [...a];
    for (let i = 0; i < 3 && out.length > 0; i++) {
        const [s, e] = [b[i], b[(i + 1) % 3]], side = (p: P) => turn(s, e, p) * way, kept: P[] = [];
        out.forEach((p, k) => {
            const q = out[(k + 1) % out.length], [dp, dq] = [side(p), side(q)];
            if (dp >= 0) kept.push(p);
            if (dp > 0 !== dq > 0 && dp !== dq) { const t = dp / (dp - dq); kept.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]); }
        });
        out = kept;
    }
    return out;
}

const areaOf = (p: readonly P[]) => Math.abs(p.reduce((n, a, i) => { const b = p[(i + 1) % p.length]; return n + a[0] * b[1] - a[1] * b[0]; }, 0)) / 2;

/** Where two flat sides, both in the world, lie on each other; null where they don't. */
function shared(a: Flat, b: Flat, size: number): { at: V[]; area: number } | null {
    if (dot(a.normal, b.normal) < 0.99999 || Math.abs(dot(a.normal, sub(b.tris[0][0], a.tris[0][0]))) > size * 2e-5) return null;
    const u0 = cross(a.normal, Math.abs(a.normal[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0]), l = Math.hypot(...u0), u: V = [u0[0] / l, u0[1] / l, u0[2] / l], v = cross(a.normal, u);
    const o = a.tris[0][0], flat = (t: Tri) => t.map((p): P => { const d = sub(p, o); return [dot(d, u), dot(d, v)]; });
    const boxed = (t: P[]) => ({ t, x0: Math.min(t[0][0], t[1][0], t[2][0]), x1: Math.max(t[0][0], t[1][0], t[2][0]), y0: Math.min(t[0][1], t[1][1], t[2][1]), y1: Math.max(t[0][1], t[1][1], t[2][1]) });
    const others = b.tris.map((t) => boxed(flat(t)));
    let area = 0;
    const pieces: { area: number; at: V }[] = [];
    for (const tri of a.tris) {
        const s = boxed(flat(tri));
        for (const t of others) {
            if (s.x1 <= t.x0 || t.x1 <= s.x0 || s.y1 <= t.y0 || t.y1 <= s.y0) continue;
            const both = common(s.t, t.t), piece = both.length > 2 ? areaOf(both) : 0;
            if (!(piece > 0)) continue;
            area += piece;
            const mid = both.reduce<P>((m, p) => [m[0] + p[0] / both.length, m[1] + p[1] / both.length], [0, 0]);
            pieces.push({ area: piece, at: along(along(o, u, mid[0]), v, mid[1]) });
        }
    }
    // Sides that only touch along a line have a sliver in common by rounding.
    if (area < Math.min(a.area, b.area) * 0.01) return null;
    return { area, at: pieces.sort((p, q) => q.area - p.area).slice(0, 4).map((p) => p.at) };
}

/** Whether anything flat stands between `at` and `eye`. Round things are seen past, so more is told rather than less. */
function hidden(at: V, normal: V, eye: V, all: readonly Standing[], flats: (s: Standing) => readonly Flat[], size: number): boolean {
    const start = along(at, normal, size * 1e-4), way = sub(eye, start);
    for (const s of all) {
        if (s.clear) continue;
        for (const f of flats(s)) {
            const down = dot(f.normal, way);
            if (down === 0) continue;
            const t = dot(f.normal, sub(f.tris[0][0], start)) / down;
            if (t <= 0 || t >= 1) continue;
            const hit = along(start, way, t);
            if (f.tris.some(([a, b, c]) => { const n = [cross(sub(b, a), sub(hit, a)), cross(sub(c, b), sub(hit, b)), cross(sub(a, c), sub(hit, c))]; return n.every((v) => dot(v, f.normal) >= 0); })) return true;
        }
    }
    return false;
}

/** The same looks on both: nobody sees which is in front. A picture or a pattern lies on each in its own way. */
const plainLook = (m: Material3D) => !Object.values(m).some((v) => typeof v === "object" && v !== null);
const clear = (m: Material3D) => m.visible === false || m.type === "shadow" || ((m as { opacity?: number }).opacity ?? 1) < 1 || (m as { depthTest?: boolean }).depthTest === false || (m as { polygonOffset?: boolean }).polygonOffset === true;

function drawn(scene: Scene3D): { all: Placed[]; eye: V | null } {
    let eye: V | null = null;
    const out: Placed[] = [], scopes = [{ world: identity4(), node: "", visible: true }];
    for (const op of scene.ops()) {
        const scope = scopes[scopes.length - 1];
        if (op.kind === "push") {
            const t = op.transform as { key?: unknown; visible?: boolean } | undefined;
            scopes.push({ world: multiply4(scope.world, transformMatrix4(op.transform, scope.world)), node: t?.key === undefined ? scope.node : String(t.key), visible: scope.visible && t?.visible !== false });
        } else if (op.kind === "pop") {
            if (scopes.length > 1) scopes.pop();
        } else if (op.kind === "camera") {
            eye = placed(scope.world, from(resolveCameraPlacement(op.camera).position));
        } else if (op.kind === "mesh" && op.geometry.type === "solid" && scope.visible && op.transform?.visible !== false) {
            out.push({ solid: solidOf(op.geometry), node: scope.node, world: multiply4(scope.world, transformMatrix4(op.transform, scope.world)), material: op.material as Material3D, parts: Boolean(op.parts) });
        }
    }
    return { all: out, eye };
}

const same = (a: Placed, b: Placed) => (a.solid === b.solid || a.solid.key === b.solid.key) && a.node === b.node && a.parts === b.parts && a.world.every((v, k) => v === b.world[k])
    && (a.material === b.material || JSON.stringify(a.material) === JSON.stringify(b.material));

const nameOf = (s: Standing) => { const { recipe } = s.solid.flattened(), op = String(recipe.nodes[recipe.root]?.op ?? "solid"); return recipe.root === op ? `the ${op}` : `\`${recipe.root}\` (${op})`; };
const short = (v: number) => String(Number(v.toPrecision(2)));

/** Remembers what it found while nothing moves, as most frames only move the camera. */
export class SharedFaces {
    private before: { of: readonly Placed[]; all: readonly Standing[]; pairs: readonly Pair[]; flats: (s: Standing) => readonly Flat[] } | null = null;
    private changed = 0;

    /** `playing`: nobody reads what is found, and the next frame waits. */
    find(scene: Scene3D, mesh: SolidMesher, playing = false): RenderIssue[] {
        if (playing) return [];
        const { all, eye } = drawn(scene);
        if (all.length < 2 || all.length > MOST) return [];
        const was = this.before;
        const still = was !== null && was.of.length === all.length && all.every((s, i) => same(s, was.of[i]));
        if (!still && was && this.changed++ % EVERY !== EVERY - 1) return [];
        let lacks = false;
        const found = still ? was : this.compare(all, (solid) => { const m = mesh(solid); lacks ||= !m; return m; });
        // A mesh that isn't there yet is asked for again.
        this.before = lacks ? null : found;
        const { pairs, flats, all: stood } = found;
        if (pairs.length === 0) return [];
        const seen = pairs.filter((p) => !eye || p.at.some((q) => dot(p.normal, sub(eye, q)) > 0 && !hidden(q, p.normal, eye, stood, flats, Math.sqrt(p.area))));
        return seen.slice(0, TOLD).map(({ a, b, area }) => {
            const [of, on] = [a, b].map((s) => (s.node ? `${nameOf(s)} of "${s.node}"` : nameOf(s)));
            const gap = eye ? Math.hypot(...sub(eye, from(center(b.box)))) / 2000 : Math.sqrt(area) / 100;
            return {
                kind: "data", feature: `3d:shared-face:${b.node}:${b.solid.flattened().recipe.root}`,
                message: `${upper(of)} and ${on} have a side in the same plane, where ${short(area)} square metres of them flicker: neither is in front. Move or shrink one by ${short(gap)} or more, or make them one solid with \`union\`.`,
                ...(a.node && { nodeId: a.node }),
            };
        });
    }

    private compare(of: readonly Placed[], mesh: SolidMesher): NonNullable<SharedFaces["before"]> {
        const all = of.flatMap((s, i): Standing[] => {
            const bounds = s.solid.bounds;
            return bounds ? [{ ...s, box: transformBox3(bounds, s.world), clear: clear(s.material), looks: plainLook(s.material) && !s.parts ? JSON.stringify(s.material) : `own:${i}` }] : [];
        });
        const flats = (s: Standing) => (s.flats ??= (plainFlats(s.solid) ?? meshed(s.solid, mesh)).map((f) => through(s.world, f)));
        const order = all.filter((s) => !s.clear).sort((a, b) => a.box.min.x - b.box.min.x), pairs: Pair[] = [];
        for (let i = 0; i < order.length; i++) {
            const a = order[i];
            for (let k = i + 1; k < order.length && order[k].box.min.x <= a.box.max.x; k++) {
                const b = order[k];
                if (a.looks === b.looks || !touch(a.box, b.box)) continue;
                const size = Math.hypot(...sub(from(a.box.max), from(a.box.min)), ...sub(from(b.box.max), from(b.box.min)));
                let most: Pair | null = null;
                for (const f of flats(a)) for (const g of flats(b)) {
                    const s = shared(f, g, size);
                    if (s) { const pair = { a, b, normal: f.normal, ...s }; pairs.push(pair); if (!most || pair.area > most.area) most = pair; }
                }
            }
        }
        return { of, all, pairs, flats };
    }
}

const upper = (s: string) => s[0].toUpperCase() + s.slice(1);
const center = ({ min, max }: Box3): Vector3 => ({ x: (min.x + max.x) / 2, y: (min.y + max.y) / 2, z: (min.z + max.z) / 2 });
const meshed = (solid: Solid, mesh: SolidMesher) => { const m = mesh(solid); return m ? meshFlats(m) : []; };
