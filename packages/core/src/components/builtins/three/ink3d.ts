import { profileOps, type WidthProfileResolved } from "@/attributes/shape/stroke/profile";
import type { InkPath } from "@/components/builtins/geometry/sketch-ink";
import { flatUnion, type FlatMesh } from "@/components/builtins/three/flat-union";
import type { BufferGeometry3D } from "@/render3d/geometry";

/** A pen's `weight` and the lengths of its ink are in hundredths of a world unit: the "pixels" of a sheet. */
export const INK_UNIT = 0.01;

/** How far an edge may stray from the curve it stands for, in hundredths of a unit. */
const SAG = 0.02;
/** A turn this sharp from one sample to the next is a corner, which a round join fills. */
const CORNER = 0.5;
/** The longest stretch whose width runs in a straight line. */
const WIDTH_STEP = 20;
const DEEPEST = 8;
const ARC_STEPS = 10;

type Pt = readonly [x: number, y: number];
type Cubic = readonly [Pt, Pt, Pt, Pt];

/** A place on the line: where, the unit direction of travel, and the reach to either side. */
interface Sample {
    x: number;
    y: number;
    tx: number;
    ty: number;
    left: number;
    right: number;
}

export interface InkShape {
    /** Hundredths of a unit, as the size of the sheet. */
    weight: number;
    profile: WidthProfileResolved | undefined;
    width: number;
    height: number;
    /** The part of the line drawn, 0–1 of its length. */
    start: number;
    end: number;
    /** Cover every spot once, for ink that is seen through. */
    once: boolean;
}

/**
 * One stroke as triangles on the sheet, in world units. Each is there twice, once for either side, so that a sheet
 * drawn with `faces: "front"` is seen from both in one draw.
 */
export function inkGeometry(ink: InkPath, shape: InkShape): BufferGeometry3D | null {
    const drawn = band(samplesOf(ink, shape));
    if (drawn.index.length === 0) return null;
    const { xy, index } = shape.once ? flatUnion(drawn) : drawn;
    const corners = xy.length / 2;
    if (index.length === 0) return null;

    const position = new Float32Array((corners + 2) * 3);
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let i = 0; i < corners; i++) {
        const x = position[i * 3] = xy[i * 2] * INK_UNIT, y = position[i * 3 + 1] = xy[i * 2 + 1] * INK_UNIT;
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x);
        maxY = Math.max(maxY, y);
    }
    // Two corners no triangle has put the middle of every stroke's vertices at the sheet's own: blended meshes are
    // drawn far to near by that middle, so strokes of one sheet tie and keep the order they were drawn in.
    const reachX = Math.max(-minX, maxX), reachY = Math.max(-minY, maxY);
    position.set([-reachX, -reachY, 0, reachX, reachY, 0], corners * 3);

    const both = new Uint32Array(index.length * 2);
    both.set(index);
    for (let i = 0; i < index.length; i += 3) both.set([index[i], index[i + 2], index[i + 1]], index.length + i);
    return {
        type: "buffer", position, index: both, staticData: true,
        bounds: { min: { x: minX, y: minY, z: 0 }, max: { x: maxX, y: maxY, z: 0 } },
    };
}

/** The line's samples, close enough together for its curve and its width. */
function samplesOf(ink: InkPath, { weight, profile, width, height, start, end }: InkShape): Sample[] {
    const out: Sample[] = [];
    const even = { left: weight / 2, right: weight / 2 };
    const reachAt = (along: () => number) => {
        if (!profile) return even;
        const { left, right } = profileOps.at(profile, along());
        return { left: left * weight, right: right * weight };
    };
    // A drawing's y runs down, the sheet's up.
    const onSheet = (x: number, y: number): Pt => [x * width, -y * height];
    const from = start * ink.length, to = end * ink.length;
    let pen: Pt = [0, 0];
    let i = -1;
    for (const c of ink.commands) {
        if (c.type === "M") pen = onSheet(c.x, c.y);
        if (c.type !== "C") continue;
        i++;
        const whole: Cubic = [pen, onSheet(c.x1, c.y1), onSheet(c.x2, c.y2), onSheet(c.x, c.y)];
        pen = whole[3];
        // A dot's path is a hair with no length of its own.
        const d0 = ink.at[i] ?? 0, d1 = ink.at[i + 1] ?? 0;
        if (ink.length > 0 && (d1 <= from || d0 >= to || d1 <= d0)) continue;
        let measured: Arc | undefined;
        const arc = () => (measured ??= arcOf(whole));
        const t0 = d0 < from ? arc().at((from - d0) / (d1 - d0)) : 0, t1 = d1 > to ? arc().at((to - d0) / (d1 - d0)) : 1;
        const reach = (t: number) => reachAt(() => (ink.length > 0 ? (d0 + (d1 - d0) * arc().share(t)) / ink.length : 0));
        const add = (p: Pt, facing: Pt | null, t: number) => {
            const last = out[out.length - 1];
            const [tx, ty] = facing ?? (last ? [last.tx, last.ty] : [1, 0]);
            out.push({ x: p[0], y: p[1], tx, ty, ...reach(t) });
        };
        const fill = (part: Cubic, a: number, z: number, depth: number) => {
            const p = reach(a), q = reach(z);
            if (depth < DEEPEST && (bends(part, Math.max(p.left, p.right, q.left, q.right)) || (profile && widens(part, a, z)))) {
                const mid = (a + z) / 2;
                const [one, two] = split(part, 0.5);
                fill(one, a, mid, depth + 1);
                fill(two, mid, z, depth + 1);
            } else add(part[3], direction(part[3], part[2], part[1], part[0], -1), z);
        };
        const widens = (part: Cubic, a: number, z: number) => {
            if (Math.hypot(part[3][0] - part[0][0], part[3][1] - part[0][1]) > WIDTH_STEP) return true;
            const p = reach(a), q = reach(z), m = reach((a + z) / 2);
            return Math.abs(m.left - (p.left + q.left) / 2) > SAG || Math.abs(m.right - (p.right + q.right) / 2) > SAG;
        };
        const part = t0 > 0 || t1 < 1 ? cut(whole, t0, t1) : whole;
        const ahead = direction(part[0], part[1], part[2], part[3], 1);
        const last = out[out.length - 1];
        // Where the line turns back on itself its two sides face two ways from one point.
        if (!last || (ahead && last.tx * ahead[0] + last.ty * ahead[1] < Math.cos(CORNER))) add(part[0], ahead, t0);
        fill(part, t0, t1, 0);
    }
    return out;
}

/** The unit direction from `from` to the first of the others that is elsewhere, or back from it. */
function direction(from: Pt, a: Pt, b: Pt, c: Pt, sign: 1 | -1): Pt | null {
    for (const p of [a, b, c]) {
        const x = (p[0] - from[0]) * sign, y = (p[1] - from[1]) * sign, l = Math.hypot(x, y);
        if (l > 1e-9) return [x / l, y / l];
    }
    return null;
}

/** Whether a straight piece in place of `c` would stray, on the line itself or on the edge `reach` away from it. */
function bends(c: Cubic, reach: number): boolean {
    let turn = 0, length = 0;
    let last: Pt | null = null;
    for (let i = 0; i < 3; i++) {
        const x = c[i + 1][0] - c[i][0], y = c[i + 1][1] - c[i][1], l = Math.hypot(x, y);
        if (l <= 1e-9) continue;
        if (last) turn += Math.abs(Math.atan2(last[0] * y - last[1] * x, last[0] * x + last[1] * y));
        last = [x, y];
        length += l;
    }
    return length > SAG && (length + reach * turn) * turn > 8 * SAG;
}

const mix = (p: Pt, q: Pt, t: number): Pt => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];

function split(c: Cubic, t: number): [Cubic, Cubic] {
    const a = mix(c[0], c[1], t), b = mix(c[1], c[2], t), d = mix(c[2], c[3], t);
    const ab = mix(a, b, t), bd = mix(b, d, t), at = mix(ab, bd, t);
    return [[c[0], a, ab, at], [at, bd, d, c[3]]];
}

/** The stretch of a cubic between two of its parameters. */
function cut(c: Cubic, t0: number, t1: number): Cubic {
    const head = t1 < 1 ? split(c, t1)[0] : c;
    return t0 > 0 ? split(head, Math.min(1, t0 / t1))[1] : head;
}

interface Arc {
    share(t: number): number;
    at(share: number): number;
}

/** Between a cubic's parameter and the share of its length up to there. */
function arcOf(c: Cubic): Arc {
    const sums = [0];
    let [x, y] = c[0];
    for (let k = 1; k <= ARC_STEPS; k++) {
        const t = k / ARC_STEPS, u = 1 - t, a = u * u * u, b = 3 * u * u * t, d = 3 * u * t * t, e = t * t * t;
        const px = a * c[0][0] + b * c[1][0] + d * c[2][0] + e * c[3][0], py = a * c[0][1] + b * c[1][1] + d * c[2][1] + e * c[3][1];
        sums.push(sums[k - 1] + Math.hypot(px - x, py - y));
        [x, y] = [px, py];
    }
    const total = sums[ARC_STEPS] || 1;
    return {
        share: (t) => {
            const k = Math.min(ARC_STEPS - 1, Math.floor(t * ARC_STEPS));
            return (sums[k] + (sums[k + 1] - sums[k]) * (t * ARC_STEPS - k)) / total;
        },
        at: (share) => {
            const d = Math.min(1, Math.max(0, share)) * total;
            let k = 0;
            while (k < ARC_STEPS - 1 && sums[k + 1] < d) k++;
            const step = sums[k + 1] - sums[k];
            return (k + (step > 0 ? Math.min(1, (d - sums[k]) / step) : 0)) / ARC_STEPS;
        },
    };
}

/** The band along the samples, with round ends and corners. Its triangles may overlap and wind either way. */
function band(samples: readonly Sample[]): FlatMesh {
    const mesh: FlatMesh = { xy: [], index: [] };
    const put = (x: number, y: number) => mesh.xy.push(x, y) / 2 - 1;
    /**
     * Half a disc across the band at `s`, from its left side round to its right or the other way. All its triangles
     * meet in the corner it starts at: a corner in the middle would lie inside the band's own side and let specks through.
     */
    const half = (s: Sample, from: number, to: number, side: 1 | -1) => {
        const radius = (s.left + s.right) / 2;
        if (radius <= 0) return;
        const off = (s.left - s.right) / 2, x = s.x - s.ty * off, y = s.y + s.tx * off;
        const steps = Math.max(4, Math.ceil(Math.PI / (2 * Math.acos(Math.max(0, 1 - SAG / radius)))));
        const begin = Math.atan2(s.tx * side, -s.ty * side);
        const round = (i: number) => {
            const angle = begin + (Math.PI * i) / steps;
            return put(x + Math.cos(angle) * radius, y + Math.sin(angle) * radius);
        };
        let last = round(1);
        for (let i = 2; i <= steps; i++) {
            const next = i === steps ? to : round(i);
            mesh.index.push(from, last, next);
            last = next;
        }
    };
    const disc = (s: Sample, left: number, right: number) => {
        half(s, left, right, 1);
        half(s, right, left, -1);
    };
    let before: { s: Sample; left: number; right: number } | null = null;
    for (const s of samples) {
        const left = put(s.x - s.ty * s.left, s.y + s.tx * s.left), right = put(s.x + s.ty * s.right, s.y - s.tx * s.right);
        if (!before) half(s, left, right, 1);
        else {
            mesh.index.push(before.left, before.right, left, left, before.right, right);
            if (before.s.tx * s.tx + before.s.ty * s.ty < Math.cos(CORNER)) {
                disc(before.s, before.left, before.right);
                disc(s, left, right);
            }
        }
        before = { s, left, right };
    }
    if (before) half(before.s, before.right, before.left, -1);
    return mesh;
}
