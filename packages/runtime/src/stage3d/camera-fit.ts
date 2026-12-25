import type { SubjectMask } from "@motionscript/core";
import type { GivenCamera3D, PictureSize3D } from "./camera";
import { along, dot, viewOf, type PhotoView, type Triple } from "./photo-view";

/** How a comparison moved the camera so that the model covers the subject better. */
export interface CameraMove3D {
    /** Degrees the view turned about the model, and degrees it rolled. */
    turned: number;
    rolled: number;
    /** Nearer or farther, as a share of the distance: 0.02 is 2% farther. */
    farther: number;
    /** How far the model moved in the picture, in the photo's pixels, right and down. */
    shifted: [number, number];
    /** Intersection over union with the camera as given, and as moved. */
    before: number;
    after: number;
}

/** What a fit asks to be drawn: the model from a view, as a mask of the size compared at. */
type Draw = (view: PhotoView) => Promise<SubjectMask>;

/** How far each may go, one deviation: turned about the upright axis, tilted, rolled (radians), across and up (shares of the subject), nearer (share). */
interface Slack { turn: number; share: number }
const ROLL = 0.02, ACROSS = 0.03;
/** An outline of the right model lies this near the subject's, as a share of its size; what is much farther is the model's fault and pulls no more. */
const NEAR = 0.012;
/** The outline's points say about as much as this many that know nothing of each other. */
const WORTH = 40;
const STEPS = [0.03, 0.03, 0.03, 0.02, 0.02, 0.04];
/** How many times {@link NEAR} still counts as near, round by round: wide first, so that a camera far off is pulled in. */
const REACH = [4, 2.5, 1.5, 1, 1, 1];

/**
 * Moves a camera a little, so that the model as it is covers the subject as well as it can: Gauss and Newton's method on
 * the distances from the subject's outline to the model's, with a price on every move and none on the lens. A model of
 * the wrong shape keeps its differences, because far-off outline pulls no harder than near one.
 */
export async function fitCamera(given: GivenCamera3D, photo: PictureSize3D, wanted: SubjectMask, middle: Triple, draw: Draw): Promise<{ camera: GivenCamera3D; move: CameraMove3D } | null> {
    const from = viewOf(given, photo);
    if (from.camera.type !== "perspective") return null;
    const depth = dot([middle[0] - from.eye[0], middle[1] - from.eye[1], middle[2] - from.eye[2]], from.forward);
    const points = outlinePoints(wanted);
    if (!(depth > 0) || points.length < 8) return null;
    const size = Math.sqrt(wanted.data.reduce((sum, v) => sum + (v ? 1 : 0), 0));
    // The size of the subject at the model's depth, in the model's units.
    const span = (size * (photo.width / wanted.width)) / from.perUnit(depth);
    const slack: Slack = { turn: Math.min(0.1, Math.max(0.02, ((given.within?.direction ?? 5) * Math.PI) / 180 / 2)), share: Math.min(0.15, Math.max(0.02, (given.within?.distance ?? 0.1) / 2)) };
    const sigma = [slack.turn, slack.turn, ROLL, ACROSS, ACROSS, slack.share];

    const viewAt = (q: readonly number[]) => moved(from, middle, depth, span, q);
    const look = async (q: readonly number[], reach: number) => {
        const mask = await draw(viewOf(viewAt(q), photo));
        const off = signedDistances(mask);
        const r = points.map(([x, y]) => off(x, y) / size / NEAR / reach);
        // Geman and McClure's loss: a residual past a few deviations counts, and hardly pulls.
        const cost = (r.reduce((sum, v) => sum + (v * v) / (1 + (v * v) / 9), 0) / points.length) * WORTH + q.reduce((sum, v, i) => sum + (v / sigma[i]) ** 2, 0);
        return { r, cost, mask };
    };

    let q = [0, 0, 0, 0, 0, 0];
    const first = await look(q, REACH[0]);
    if (!first.mask.data.some(Boolean)) return null;
    let now = first;
    for (const [round, reach] of REACH.entries()) {
        if (round > 0 && reach !== REACH[round - 1]) now = await look(q, reach);
        const step = STEPS.map((v) => v / Math.min(4, round + 1));
        const slopes: number[][] = [];
        for (let i = 0; i < q.length; i++) {
            const ahead = await look(q.map((v, k) => (k === i ? v + step[i] : v)), reach);
            const behind = await look(q.map((v, k) => (k === i ? v - step[i] : v)), reach);
            slopes.push(ahead.r.map((v, n) => (v - behind.r[n]) / (2 * step[i])));
        }
        const weight = now.r.map((v) => WORTH / points.length / (1 + (v * v) / 9) ** 2);
        const A = q.map((_, i) => q.map((__, k) => slopes[i].reduce((sum, v, n) => sum + v * slopes[k][n] * weight[n], 0) + (i === k ? 1 / sigma[i] ** 2 : 0)));
        const b = q.map((v, i) => -slopes[i].reduce((sum, s, n) => sum + s * now.r[n] * weight[n], 0) - v / sigma[i] ** 2);
        const by = solved(A, b);
        if (!by) break;
        let better = false;
        for (const share of [1, 0.5, 0.25]) {
            const next = q.map((v, i) => v + by[i] * share), seen = await look(next, reach);
            if (seen.cost >= now.cost - 0.01) continue;
            [q, now, better] = [next, seen, true];
            break;
        }
        if (reach > 1) continue;
        if (!better || Math.max(...by.map((v, i) => Math.abs(v) / sigma[i])) < 0.05) break;
    }
    const camera = { ...given, ...viewAt(q) };
    const degrees = (v: number) => (v * 180) / Math.PI, px = span * from.perUnit(depth);
    return {
        camera,
        move: {
            turned: degrees(Math.hypot(q[0] * Math.hypot(from.forward[0], from.forward[2]), q[1])), rolled: degrees(q[2]), farther: Math.exp(q[5]) - 1,
            shifted: [q[3] * px, -q[4] * px], before: overlapOf(wanted, first.mask), after: overlapOf(wanted, now.mask),
        },
    };
}

/** The camera after `q`: turned about an upright axis through `middle`, tilted, rolled, shifted across and up, and farther. */
function moved(view: PhotoView, middle: Triple, depth: number, span: number, [yaw, tilt, roll, x, y, away]: readonly number[]): Pick<GivenCamera3D, "camera"> {
    const about = (v: Triple, axis: Triple, angle: number): Triple => {
        const c = Math.cos(angle), s = Math.sin(angle), d = dot(axis, v) * (1 - c);
        return [
            v[0] * c + (axis[1] * v[2] - axis[2] * v[1]) * s + axis[0] * d,
            v[1] * c + (axis[2] * v[0] - axis[0] * v[2]) * s + axis[1] * d,
            v[2] * c + (axis[0] * v[1] - axis[1] * v[0]) * s + axis[2] * d,
        ];
    };
    const whole = (v: Triple): Triple => {
        const yawed = about(v, [0, 1, 0], yaw);
        return about(yawed, about(view.right, [0, 1, 0], yaw), -tilt);
    };
    let [right, up] = [whole(view.right), whole(view.up)];
    const forward = whole(view.forward);
    [right, up] = [about(right, forward, roll), about(up, forward, roll)];
    const farther = Math.exp(away), from: Triple = [view.eye[0] - middle[0], view.eye[1] - middle[1], view.eye[2] - middle[2]];
    let eye = along(middle, whole(from), 1);
    eye = along(eye, forward, depth * (1 - farther));
    // The camera goes left for the model to go right.
    eye = along(along(eye, right, -x * span), up, -y * span);
    const back: Triple = [-forward[0], -forward[1], -forward[2]];
    const camera = { type: "perspective" as const, position: { x: eye[0], y: eye[1], z: eye[2] }, quaternion: quaternionOf(right, up, back) };
    const { fov, lens, sensor } = view.camera as { fov?: number; lens?: number; sensor?: number };
    return { camera: { ...camera, ...(fov !== undefined && { fov }), ...(lens !== undefined && { lens }), ...(sensor !== undefined && { sensor }) } };
}

function quaternionOf([a, b, c]: Triple, [d, e, f]: Triple, [g, h, i]: Triple): { x: number; y: number; z: number; w: number } {
    const [w, x, y, z] = [1 + a + e + i, 1 + a - e - i, 1 - a + e - i, 1 - a - e + i].map((v) => Math.sqrt(Math.max(0, v)) / 2);
    const top = Math.max(w, x, y, z);
    if (top === w) return { w, x: (f - h) / (4 * w), y: (g - c) / (4 * w), z: (b - d) / (4 * w) };
    if (top === x) return { x, w: (f - h) / (4 * x), y: (b + d) / (4 * x), z: (g + c) / (4 * x) };
    if (top === y) return { y, w: (g - c) / (4 * y), x: (b + d) / (4 * y), z: (f + h) / (4 * y) };
    return { z, w: (b - d) / (4 * z), x: (g + c) / (4 * z), y: (f + h) / (4 * z) };
}

/** Pixels on the edge of a mask, a few hundred spread along it; where the picture cuts the subject off is no edge of it. */
function outlinePoints({ width, height, data }: SubjectMask): [number, number][] {
    const all: [number, number][] = [];
    for (let y = 1; y < height - 1; y++) {
        for (let x = 1; x < width - 1; x++) {
            const i = y * width + x;
            if (data[i] && (!data[i - 1] || !data[i + 1] || !data[i - width] || !data[i + width])) all.push([x, y]);
        }
    }
    const step = Math.max(1, Math.floor(all.length / 400));
    return all.filter((_, i) => i % step === 0);
}

/** How far outside a mask a pixel is, below 0 inside, by a two-pass chamfer. */
function signedDistances({ width, height, data }: SubjectMask): (x: number, y: number) => number {
    const passes = (inside: boolean) => {
        const out = new Float32Array(width * height);
        for (let i = 0; i < out.length; i++) out[i] = Boolean(data[i]) === inside ? 0 : 1e6;
        const relax = (i: number, j: number, by: number) => { if (out[j] + by < out[i]) out[i] = out[j] + by; };
        for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
            const i = y * width + x;
            if (x > 0) relax(i, i - 1, 1);
            if (y > 0) { relax(i, i - width, 1); if (x > 0) relax(i, i - width - 1, Math.SQRT2); if (x < width - 1) relax(i, i - width + 1, Math.SQRT2); }
        }
        for (let y = height - 1; y >= 0; y--) for (let x = width - 1; x >= 0; x--) {
            const i = y * width + x;
            if (x < width - 1) relax(i, i + 1, 1);
            if (y < height - 1) { relax(i, i + width, 1); if (x < width - 1) relax(i, i + width + 1, Math.SQRT2); if (x > 0) relax(i, i + width - 1, Math.SQRT2); }
        }
        return out;
    };
    const outside = passes(true), inside = passes(false);
    return (x, y) => { const i = y * width + x; return outside[i] > 0 ? outside[i] - 0.5 : 0.5 - inside[i]; };
}

export function overlapOf(a: SubjectMask, b: SubjectMask): number {
    let both = 0, either = 0;
    for (let i = 0; i < a.data.length; i++) {
        if (a.data[i] && b.data[i]) both++;
        if (a.data[i] || b.data[i]) either++;
    }
    return either === 0 ? 0 : both / either;
}

function solved(A: number[][], b: number[]): number[] | null {
    const n = b.length, m = A.map((row, i) => [...row, b[i]]);
    for (let i = 0; i < n; i++) {
        const pivot = m.slice(i).reduce((best, row, k) => (Math.abs(row[i]) > Math.abs(m[best][i]) ? k + i : best), i);
        if (Math.abs(m[pivot][i]) < 1e-12) return null;
        [m[i], m[pivot]] = [m[pivot], m[i]];
        for (let k = i + 1; k < n; k++) {
            const by = m[k][i] / m[i][i];
            for (let c = i; c <= n; c++) m[k][c] -= by * m[i][c];
        }
    }
    const x = new Array<number>(n).fill(0);
    for (let i = n - 1; i >= 0; i--) x[i] = (m[i][n] - m[i].slice(i + 1, n).reduce((sum, v, k) => sum + v * x[i + 1 + k], 0)) / m[i][i];
    return x;
}
