import { describe, expect, it } from "vitest";
import { invert4, transformMatrix4, type Matrix4 } from "@/render3d/matrix4";
import { resolveCameraPlacement } from "@/render3d/camera";
import { cameraOrbit } from "@/attributes/render3d/orbit";
import { CameraMatchError, matchCamera, type CameraMatchPoint } from "@/review3d/camera-match";
import { random, runTrials, seenBy, trial, turnedBy, type TrialOptions } from "./trials";

/** Lenses from 6 to 110 degrees, a third each long, normal and wide. */
const anyLens = (i: number, next: () => number) => [6 + next() * 14, 25 + next() * 35, 65 + next() * 45][i % 3];
const mixed = (noise: number, count: number, planar = false) => (i: number, next: () => number): TrialOptions => ({ noise, count, planar, fov: anyLens(i, next) });

const code = (run: () => unknown) => {
    try {
        run();
    } catch (error) {
        return (error as CameraMatchError).code;
    }
    return null;
};

// Hundreds of solves a test: seconds here, more on a shared machine.
describe("matchCamera", { timeout: 120_000 }, () => {
    it("recovers every camera from clean points", () => {
        const { failed, worst, medianFovError } = runTrials(1, 240, 1, mixed(0, 6));
        expect(failed).toBe(0);
        expect(worst).toBeLessThan(0.01);
        expect(medianFovError).toBeLessThan(1e-4);
    });

    it("recovers cameras within 3 degrees from 8 points 5 px off, missing at most 1 in 25", () => {
        const { failed, median } = runTrials(2, 240, 3, mixed(5, 8));
        expect(median).toBeLessThan(1.5);
        expect(failed / 240).toBeLessThanOrEqual(0.04);
    });

    it("recovers cameras from clean points on one plane", () => {
        expect(runTrials(3, 120, 1, mixed(0, 6, true)).failed).toBe(0);
    });

    it("recovers cameras from 4 points of a plane and 5 of a solid when the lens is known", () => {
        expect(runTrials(4, 60, 1, mixed(0, 5), true).failed).toBe(0);
        // Four points can fit a second camera as exactly, which the solver has to say.
        const { failed, warned } = runTrials(5, 60, 1, mixed(0, 4, true), true);
        expect(failed).toBe(warned);
        expect(failed).toBeLessThanOrEqual(3);
    });

    it("fits noisy points at least as well as the true camera does, so what it misses is in the points", () => {
        const next = random(6);
        for (let i = 0; i < 60; i++) {
            const t = trial(next, mixed(5, 6)(i, next));
            const match = matchCamera(t.points, t);
            const solved = match.points.reduce((sum, p) => sum + p.error! ** 2, 0);
            if (!match.points.some((p) => p.suspect)) expect(solved).toBeLessThanOrEqual(25 * 6 + 1e-6);
        }
    });

    it("says a plane seen square-on does not give the lens away", () => {
        const camera = transformMatrix4({ position: { x: 0, y: 0, z: 10 } }, null);
        const points = [[-2, -1], [2, -1], [2, 1], [-2, 1], [0, 0.5], [1, -0.5]].map(([x, y]) => ({ at: [x, y, 0] as const, pixel: seenBy(camera, 40, 1600, 1200, { x, y, z: 0 }).pixel }));
        const match = matchCamera(points, { width: 1600, height: 1200 });
        expect(match.planar).toBe(true);
        expect(match.warnings.join(" ")).toMatch(/one plane.*off|plane, seen too square-on/);
        const known = matchCamera(points, { width: 1600, height: 1200, fov: 40 });
        expect(known.position.z).toBeCloseTo(10, 2);
    });

    it("names two exchanged pairs", () => {
        const next = random(7);
        let named = 0;
        for (let i = 0; i < 30; i++) {
            const t = trial(next, { count: 8, noise: 1, fov: 45 });
            const points = t.points.map((p, k) => ({ ...p, name: `p${k}` }));
            const [a, b] = farthest(points);
            [points[a].pixel, points[b].pixel] = [points[b].pixel, points[a].pixel];
            const match = matchCamera(points, t);
            if (match.swapped?.join() === `p${a},p${b}`) {
                named++;
                expect(turnedBy(t.camera, match)).toBeLessThan(3);
                expect(match.points.filter((p) => p.suspect).map((p) => p.name)).toEqual([`p${a}`, `p${b}`]);
            }
        }
        expect(named).toBeGreaterThanOrEqual(28);
    });

    it("leaves out one wrong pair, a point behind the camera among them", () => {
        const next = random(8);
        for (let i = 0; i < 20; i++) {
            const t = trial(next, { count: 8, noise: 1, fov: 50 });
            // Straight back through the lens: a pixel only the mathematics gives it.
            const at = transformPoint(t.camera, { x: 1.5, y: 1, z: 6 });
            const { pixel, w } = seenBy(t.camera, t.fov, t.width, t.height, at);
            expect(w).toBeLessThan(0);
            const match = matchCamera([...t.points, { name: "behind", at, pixel }], t);
            expect(match.points.filter((p) => p.suspect).map((p) => p.name)).toEqual(["behind"]);
            expect(match.points[8].projected).toBeNull();
            expect(turnedBy(t.camera, match)).toBeLessThan(3);
        }
    });

    it("gives the camera as a stage's props, and level when asked", () => {
        const placed = resolveCameraPlacement({ type: "perspective", orbit: cameraOrbit(62), elevation: 21, distance: 43, target: [0, 2.6, 1] });
        const camera = transformMatrix4({ position: placed.position, rotation: { x: -21, y: cameraOrbit(62), z: 0, order: "YXZ" } }, null);
        const next = random(9);
        const points = Array.from({ length: 8 }, (): CameraMatchPoint => {
            const at = { x: next() * 14 - 7, y: next() * 9, z: next() * 9 - 5 };
            return { at, pixel: seenBy(camera, 36, 1920, 1080, at).pixel };
        });
        for (const level of [false, true]) {
            const { stage, roll, fov } = matchCamera(points, { width: 1920, height: 1080, level });
            expect(roll).toBeCloseTo(0, 3);
            expect(fov).toBeCloseTo(36, 2);
            expect(stage.orbit).toBeCloseTo(62, 2);
            expect(stage.elevation).toBeCloseTo(21, 2);
        }
    });

    it("refuses what cannot be solved", () => {
        const line = [0, 1, 2, 3, 4, 5].map((x) => ({ at: [x, x, 0] as const, pixel: [x * 10, x * 10] as const }));
        const size = { width: 100, height: 100 };
        expect(code(() => matchCamera(line, size))).toBe("POINTS_ON_A_LINE");
        expect(code(() => matchCamera(line.slice(0, 5), size))).toBe("TOO_FEW_POINTS");
        expect(code(() => matchCamera(line.slice(0, 3), { ...size, fov: 40 }))).toBe("TOO_FEW_POINTS");
        expect(code(() => matchCamera([...line.slice(0, 5), { at: [0, 0, 0], pixel: [NaN, 0] }], size))).toBe("INVALID_POINT");
    });
});

function farthest(points: readonly CameraMatchPoint[]): [number, number] {
    let best: [number, number] = [0, 1], reach = 0;
    points.forEach((a, i) => points.forEach((b, j) => {
        const d = Math.hypot(a.pixel[0] - b.pixel[0], a.pixel[1] - b.pixel[1]);
        if (i < j && d > reach) { reach = d; best = [i, j]; }
    }));
    return best;
}

function transformPoint(m: Matrix4, p: { x: number; y: number; z: number }) {
    expect(invert4(m)).not.toBeNull();
    const at = (r: number) => m[r] * p.x + m[4 + r] * p.y + m[8 + r] * p.z + m[12 + r];
    return { x: at(0), y: at(1), z: at(2) };
}
