import { invert4, multiply4, perspective4, transformMatrix4, applyMatrix4, type Matrix4 } from "@/render3d/matrix4";
import type { Vector3 } from "@/render3d/vector3";
import { matchCamera, type CameraMatch, type CameraMatchPoint } from "@/review3d/camera-match";

export function random(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return state / 4294967296;
    };
}

export interface Trial {
    width: number;
    height: number;
    fov: number;
    camera: Matrix4;
    points: CameraMatchPoint[];
}

/** Projected with the matrices picking uses, none of which the solver shares. */
export function seenBy(camera: Matrix4, fov: number, width: number, height: number, p: Vector3): { pixel: [number, number]; w: number } {
    const clip = applyMatrix4(multiply4(perspective4(fov, width / height, 0.1, 1000, 1), invert4(camera)!), p);
    return { pixel: [width / 2 + (clip.x / clip.w) * (width / 2), height / 2 - (clip.y / clip.w) * (height / 2)], w: clip.w };
}

export interface TrialOptions {
    count: number;
    fov: number;
    noise?: number;
    planar?: boolean;
}

/** A model 1 to 30 units across, anywhere, filling much of a picture taken from any side with up to 20 degrees of roll. */
export function trial(next: () => number, { count, fov, noise = 0, planar = false }: TrialOptions): Trial {
    const [width, height] = next() < 0.5 ? [1600, 1200] : [1080, 1620];
    const size = 1 + next() * 29;
    const dims = [0.4 + next() * 0.6, 0.4 + next() * 0.6, planar ? 0 : 0.4 + next() * 0.6].map((d) => (d * size) / 2);
    const middle = [0, 1, 2].map(() => (next() - 0.5) * 40);
    const orbit = planar ? (next() < 0.5 ? -1 : 1) * (20 + next() * 45) : next() * 360;
    const elevation = -20 + next() * 80;
    const roll = (next() - 0.5) * 40;
    const reach = Math.hypot(...dims);
    const half = Math.atan(Math.tan((fov * Math.PI) / 360) * Math.min(1, width / height));
    const distance = (reach / Math.sin(half)) * (0.9 + next() * 0.6);
    const a = (orbit * Math.PI) / 180, e = (elevation * Math.PI) / 180;
    const position = {
        x: middle[0] + Math.sin(a) * Math.cos(e) * distance,
        y: middle[1] + Math.sin(e) * distance,
        z: middle[2] + Math.cos(a) * Math.cos(e) * distance,
    };
    // Aimed a little off the middle, as a photo is.
    const aim = middle.map((v) => v + (next() - 0.5) * reach * 0.3);
    const yaw = Math.atan2(position.x - aim[0], position.z - aim[2]) * (180 / Math.PI);
    const pitch = -Math.atan2(position.y - aim[1], Math.hypot(position.x - aim[0], position.z - aim[2])) * (180 / Math.PI);
    const camera = transformMatrix4({ position, rotation: { x: pitch, y: yaw, z: roll, order: "YXZ" } }, null);
    const points: CameraMatchPoint[] = [];
    for (let guard = 0; points.length < count && guard < 1000; guard++) {
        const at = { x: middle[0] + (next() * 2 - 1) * dims[0], y: middle[1] + (next() * 2 - 1) * dims[1], z: middle[2] + (next() * 2 - 1) * dims[2] };
        const { pixel, w } = seenBy(camera, fov, width, height, at);
        if (w <= 0 || pixel[0] < 0 || pixel[1] < 0 || pixel[0] > width || pixel[1] > height) continue;
        const angle = next() * Math.PI * 2;
        points.push({ pixel: [pixel[0] + Math.cos(angle) * noise, pixel[1] + Math.sin(angle) * noise], at });
    }
    return { width, height, fov, camera, points };
}

/** Degrees between the true and the solved orientation, roll included. */
export function turnedBy(truth: Matrix4, match: CameraMatch): number {
    const solved = transformMatrix4(match.camera, null);
    let trace = 0;
    for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) trace += truth[c * 4 + r] * solved[c * 4 + r];
    return Math.acos(Math.min(1, Math.max(-1, (trace - 1) / 2))) * (180 / Math.PI);
}

export interface TrialSummary {
    cameras: number;
    median: number;
    p95: number;
    worst: number;
    failed: number;
    /** Of the failures, how many the solver warned about. */
    warned: number;
    medianFovError: number;
}

export function runTrials(seed: number, cameras: number, limit: number, options: (i: number, next: () => number) => TrialOptions, known = false): TrialSummary {
    const next = random(seed);
    const errors: number[] = [], fovs: number[] = [];
    let failed = 0, warned = 0;
    for (let i = 0; i < cameras; i++) {
        const t = trial(next, options(i, next));
        const match = matchCamera(t.points, { width: t.width, height: t.height, ...(known && { fov: t.fov }) });
        const error = turnedBy(t.camera, match);
        errors.push(error);
        fovs.push(Math.abs(match.fov - t.fov) / t.fov);
        if (error > limit) {
            failed++;
            if (match.warnings.some((w) => !w.includes("rolled"))) warned++;
        }
    }
    errors.sort((a, b) => a - b);
    fovs.sort((a, b) => a - b);
    const at = (q: number) => errors[Math.min(errors.length - 1, Math.floor(q * errors.length))];
    return { cameras, median: at(0.5), p95: at(0.95), worst: errors[errors.length - 1], failed, warned, medianFovError: fovs[Math.floor(fovs.length / 2)] };
}
