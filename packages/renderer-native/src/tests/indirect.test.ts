import { Env, Graphics3D, Mat, Scene3D, type Material3D, type Subframe } from "@motionscript/core";
import { afterAll, describe, expect, it } from "vitest";
import { NativeRenderer } from "../index.js";
import { adapter, grey, lab, linear, most, picture, sunAt, type Rgb } from "./lab.js";

/** What stands near a surface takes from its light and sends back, against rays traced through the same boxes. */

interface Box { lo: Rgb; hi: Rgb; red?: boolean }
interface View { position: Rgb; target: Rgb; fov?: number; frustumHeight?: number }

const add = (a: Rgb, b: Rgb, k = 1): Rgb => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const cross = (a: Rgb, b: Rgb): Rgb => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Rgb): Rgb => { const l = Math.hypot(...a); return [a[0] / l, a[1] / l, a[2] / l]; };
const smooth = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

function hit(boxes: readonly Box[], from: Rgb, way: Rgb): { t: number; n: Rgb; box: Box } | null {
    let best: { t: number; n: Rgb; box: Box } | null = null;
    for (const box of boxes) {
        let near = -Infinity, far = Infinity, axis = 0;
        for (let i = 0; i < 3; i++) {
            const p = (box.lo[i]! - from[i]!) / way[i]!, q = (box.hi[i]! - from[i]!) / way[i]!;
            if (Math.min(p, q) > near) { near = Math.min(p, q); axis = i; }
            far = Math.min(far, Math.max(p, q));
        }
        if (far < near || near < 1e-5 || near >= (best?.t ?? Infinity)) continue;
        const n: Rgb = [0, 0, 0];
        n[axis] = way[axis]! > 0 ? -1 : 1;
        best = { t: near, n, box };
    }
    return best;
}

/** How much of the light from all around is hidden from the point seen at a pixel, by all and by what is red. */
function hidden(boxes: readonly Box[], view: View, size: number, x: number, y: number, reach: number): { all: number; red: number; at: Rgb } | null {
    const f = unit(add(view.target, view.position, -1)), r = unit(cross(f, [0, 1, 0])), u = cross(r, f);
    const [sx, sy] = [((x + 0.5) / size) * 2 - 1, 1 - ((y + 0.5) / size) * 2];
    const wide = view.frustumHeight ? view.frustumHeight / 2 : Math.tan((view.fov! * Math.PI) / 360);
    const from = view.frustumHeight ? add(add(view.position, r, sx * wide), u, sy * wide) : view.position;
    const way = view.frustumHeight ? f : unit(add(add(f, r, sx * wide), u, sy * wide));
    const h = hit(boxes, from, way);
    if (!h) return null;
    const at = add(from, way, h.t), p = add(at, h.n, 1e-4);
    const a = unit(cross(h.n, Math.abs(h.n[1]) > 0.5 ? [1, 0, 0] : [0, 1, 0])), b = cross(h.n, a), N = 24;
    let all = 0, red = 0;
    for (let i = 0; i < N; i++) for (let j = 0; j < 2 * N; j++) {
        const e = (i + 0.5) / N, phi = ((j + 0.5) / N) * Math.PI;
        const met = hit(boxes, p, add(add([h.n[0] * Math.sqrt(1 - e), h.n[1] * Math.sqrt(1 - e), h.n[2] * Math.sqrt(1 - e)], a, Math.sqrt(e) * Math.cos(phi)), b, Math.sqrt(e) * Math.sin(phi)));
        if (!met) continue;
        const holds = (1 - smooth(0.6, 1, met.t / reach)) / (2 * N * N);
        all += holds;
        if (met.box.red) red += holds;
    }
    return { all, red, at };
}

const matt = (fill: string) => Mat.lit({ fill, lighting: { type: "toon" } });
const drawn = (boxes: readonly Box[], material = matt) => boxes.reduce((g, { lo, hi, red }) => g.box({
    width: hi[0] - lo[0], height: hi[1] - lo[1], depth: hi[2] - lo[2], position: add(lo, add(hi, lo, -1), 0.5), material: material(red ? "#ff0000" : "#ffffff"),
}), new Graphics3D());
const shown = (boxes: readonly Box[], { position, target, fov, frustumHeight }: View, material?: (fill: string) => ReturnType<typeof matt>) =>
    (frustumHeight ? new Scene3D().orthographic({ position, target, frustumHeight }) : new Scene3D().perspective({ position, target, fov })).tone({ mapping: "none" }).draw(drawn(boxes, material));
const all = (scene: Scene3D) => scene.light({ type: "ambient", intensity: 0.8 });

const FLOOR: Box = { lo: [-6, -0.5, -6], hi: [6, 0, 6] };
const CORNER: readonly Box[] = [FLOOR, { lo: [-6, 0, -6.5], hi: [6, 6, -1] }];
const ON_A_PLANE: readonly Box[] = [FLOOR, { lo: [-0.5, 0, -0.5], hi: [0.5, 1, 0.5] }];
const RED_WALL: readonly Box[] = [FLOOR, { lo: [1.5, 0, -6], hi: [2, 6, 6], red: true }];

describe.skipIf(!adapter)("light from what stands near", { timeout: 120_000 }, () => {
    afterAll(() => NativeRenderer.releaseDevice());
    const N = 720;

    it("dims a corner and the ground at a box as much as they hide", async () => {
        const one = lab(N);
        for (const [name, boxes, view, most] of [
            ["corner", CORNER, { position: [2, 3, 5], target: [0, 0.8, -1], fov: 40 }, 0.02],
            ["corner, no perspective", CORNER, { position: [2, 3, 5], target: [0, 0.8, -1], frustumHeight: 4.5 }, 0.02],
            ["box", ON_A_PLANE, { position: [2, 2.5, 4], target: [0, 0.3, 0], fov: 40 }, 0.03],
        ] as const) {
            const view_ = view as unknown as View;
            const open = await one.draw(all(shown(boxes, view_))), px = await one.draw(all(shown(boxes, view_)).indirect({ reach: 1, bounce: 0 }));
            let [off, count, far] = [0, 0, 0];
            for (let y = 6; y < N; y += 12) for (let x = 6; x < N; x += 12) {
                const truth = hidden(boxes, view_, N, x, y, 1);
                // Where some of it is hidden, and the picture shows by what.
                if (!truth || truth.all < 0.01 || (name === "box" && truth.at[2] < 0.5 && truth.at[0] < 0.5)) continue;
                const seen = linear(px[(y * N + x) * 4]!) / linear(open[(y * N + x) * 4]!);
                const apart = Math.abs(seen / (1 - truth.all) - 1);
                off += apart;
                count++;
                if (apart > 0.1) far++;
            }
            expect(count, name).toBeGreaterThan(100);
            expect(off / count, name).toBeLessThan(most);
            // A row or two of pixels at the edge itself is evened out with what is further off.
            expect(far / count, name).toBeLessThan(0.05);
        }
        expect(one.issues()).toEqual([]);
        one.free();
    });

    it("comes back off a red wall, less the further from it", async () => {
        const one = lab(N);
        const view: View = { position: [-2.5, 2.5, 5], target: [1.2, 0.8, 0], fov: 50 };
        const open = await one.draw(all(shown(RED_WALL, view))), px = await one.draw(all(shown(RED_WALL, view)).indirect({ reach: 1.5 }));
        const by = new Map<number, [number, number][]>();
        for (let y = 6; y < N; y += 12) for (let x = 6; x < N; x += 12) {
            const truth = hidden(RED_WALL, view, N, x, y, 1.5);
            if (!truth || truth.at[1] > 1e-3 || truth.red < 0.02) continue;
            const at = (y * N + x) * 4, [r, g] = [0, 1].map((k) => linear(px[at + k]!) / linear(open[at + k]!)) as [number, number];
            // The wall sends as much red as it takes, and no green.
            expect(Math.abs(r - 1)).toBeLessThan(0.12);
            const off = Math.round((1.5 - truth.at[0]) * 5) / 5;
            by.set(off, [...(by.get(off) ?? []), [1 - g, truth.red]]);
        }
        const means = [...by].filter(([off, all]) => off > 0 && all.length > 5).sort(([a], [b]) => a - b);
        expect(means.length).toBeGreaterThan(3);
        const mean = (all: [number, number][], k: 0 | 1) => all.reduce((sum, v) => sum + v[k], 0) / all.length;
        const rows = means.map(([off, all]) => ({ off, seen: mean(all, 0), traced: mean(all, 1) }));
        for (const [i, { off, seen, traced }] of rows.entries()) {
            expect(Math.abs(seen - traced), `${off} m off`).toBeLessThan(0.04);
            if (i > 0) expect(seen).toBeLessThan(rows[i - 1]!.seen);
        }
        one.free();
    });

    it("leaves a white room as bright as it was, matt or glossy", async () => {
        const one = lab(240);
        const view: View = { position: [2, 3, 5], target: [0, 0.8, -1], fov: 40 };
        for (const [name, material] of [["matt", matt], ["glossy", (fill: string) => Mat.lit({ fill, roughness: 0.4 })], ["metal", (fill: string) => Mat.lit({ fill, roughness: 0.3, metalness: 1 })]] as const) {
            const scene = () => shown(CORNER, view, material as typeof matt).environment(grey(0.5));
            const open = await one.draw(scene()), px = await one.draw(scene().indirect(true));
            let worst = 0;
            for (let i = 0; i < px.length; i += 4) if (open[i]! > 0) worst = Math.max(worst, Math.abs(linear(px[i]!) / linear(open[i]!) - 1));
            expect(worst, name).toBeLessThan(0.06);
        }
        one.free();
    });

    it("never dims what a light sends", async () => {
        const one = lab(240);
        const scene = () => shown(CORNER, { position: [2, 3, 5], target: [0, 0.8, -1], fov: 40 }).light({ type: "sun", intensity: 0.7, ...sunAt([1, 2, 3]) }).shadows(true);
        expect(most(await one.draw(scene()), await one.draw(scene().indirect({ strength: 2, bounce: 0 })))).toBeLessThanOrEqual(1);
        one.free();
    });

    it("closes a niche in a wall, and lays no wide band behind a pole", async () => {
        const one = lab(N);
        const niche: Box[] = [
            { lo: [-3, -1, -1.7], hi: [-0.5, 3, 0] }, { lo: [0.5, -1, -1.7], hi: [3, 3, 0] }, { lo: [-0.5, 1.6, -1.7], hi: [0.5, 3, 0] },
            { lo: [-0.5, -1, -1.7], hi: [0.5, 0, 0] }, { lo: [-0.5, 0, -1.7], hi: [0.5, 1.6, -0.7] },
        ];
        const front: View = { position: [0.93, 1.43, 4.05], target: [0, 0.8, -0.3], fov: 30 };
        const bare = await one.draw(all(shown(niche, front))), inside = await one.draw(all(shown(niche, front)).indirect({ reach: 1, bounce: 0 }));
        let [off, count] = [0, 0];
        for (let y = 6; y < N; y += 12) for (let x = 6; x < N; x += 12) {
            const truth = hidden(niche, front, N, x, y, 1);
            if (!truth || truth.all < 0.03) continue;
            off += Math.abs(linear(inside[(y * N + x) * 4]!) / linear(bare[(y * N + x) * 4]!) - 1 + truth.all);
            count++;
        }
        expect(count).toBeGreaterThan(200);
        expect(off / count).toBeLessThan(0.1);
        const boxes: Box[] = [{ lo: [-6, -6, -2], hi: [6, 6, -1] }, { lo: [-0.05, -6, 0], hi: [0.05, 6, 0.1] }];
        const view: View = { position: [1, 0, 6], target: [0, 0, 0], fov: 40 };
        const open = await one.draw(all(shown(boxes, view))), px = await one.draw(all(shown(boxes, view)).indirect({ reach: 2, bounce: 0 }));
        let least = 1, sum = 0;
        for (let x = 4; x < N - 4; x++) {
            const at = (Math.floor(N / 2) * N + x) * 4, seen = linear(px[at]!) / linear(open[at]!);
            least = Math.min(least, seen);
            sum += 1 - seen;
        }
        expect(least).toBeGreaterThan(0.85);
        expect(sum / N).toBeLessThan(0.02);
        one.free();
    });

    it("keeps to a thing's own thickness, however far it looks", async () => {
        const one = lab(N);
        const boxes: Box[] = [{ lo: [-9, -9, -2], hi: [9, 9, -1.5] }, { lo: [-0.4, -0.4, -0.4], hi: [0.4, 0.4, 0.4] }];
        const view: View = { position: [1, 1, 6], target: [0, 0, 0], fov: 40 };
        const open = await one.draw(all(shown(boxes, view)));
        for (const [reach, by] of [[0.7, 0.01], [50, 0.05]] as const) {
            const px = await one.draw(all(shown(boxes, view)).indirect({ reach, bounce: 0 }));
            let [off, count] = [0, 0];
            for (let y = 6; y < N; y += 12) for (let x = 6; x < N; x += 12) {
                const truth = hidden(boxes, view, N, x, y, reach);
                if (!truth || truth.at[2] > -1.4) continue;
                off += Math.abs(linear(px[(y * N + x) * 4]!) / linear(open[(y * N + x) * 4]!) - 1 + truth.all);
                count++;
            }
            expect(off / count, `reach ${reach}`).toBeLessThan(by);
        }
        one.free();
    });

    it("leaves a room's corner the light its walls send each other", async () => {
        const one = lab(900);
        const [W, H, D] = [2.5, 2.6, 2];
        const walls: Box[] = [
            { lo: [-W, -0.1, -D], hi: [W, 0, D] }, { lo: [-W, H, -D], hi: [W, H + 0.1, D] }, { lo: [-W, -0.1, -D - 0.1], hi: [W, H + 0.1, -D] },
            { lo: [-W - 0.1, -0.1, -D - 0.1], hi: [-W, H + 0.1, D] }, { lo: [W, -0.1, -D - 0.1], hi: [W + 0.1, H + 0.1, D] },
        ];
        // Traced with all bounces: what the back wall gets 5 cm from the side one, of what its middle gets.
        for (const [color, traced] of [[0.5, 0.713], [0.8, 0.866], [0.95, 0.963]] as const) {
            const fill = `#${Math.round(255 * (1.055 * color ** (1 / 2.4) - 0.055)).toString(16).repeat(3)}`;
            const px = await one.draw(shown(walls, { position: [0, 1.3, 5], target: [0, 1.3, -D], fov: 45 }, () => matt(fill)).light({ type: "ambient", intensity: 0.9 }).indirect({ reach: 1 }));
            const at = (x: number) => {
                const column = Math.floor(450 + (x * 450) / Math.tan(Math.PI / 8) / 7);
                return [440, 445, 450, 455].reduce((sum, row) => sum + linear(px[(row * 900 + column) * 4]!), 0);
            };
            expect(Math.abs(at(0.05 - W) / at(0) - traced), `walls of ${color}`).toBeLessThan(0.04);
        }
        one.free();
    });

    it("lights what is around a glowing thing, also behind it", async () => {
        const one = lab(N);
        const room: Box[] = [{ lo: [-3, -0.1, -3], hi: [3, 0, 3] }, { lo: [-3, 0, -1.6], hi: [3, 3, -1.5] }];
        const scene = (material: Material3D) => shown(room, { position: [1.2, 2.25, 5.64], target: [0, 0.6, 0], fov: 27 }, () => matt("#e7e7e7"))
            .draw(new Graphics3D().box({ width: 1.6, height: 0.5, depth: 0.06, position: [0, 1.2, -1.4], material }));
        for (const [name, bright, material] of [
            ["glowing", 3, Mat.lit({ fill: "#000000", emission: "#ffffff", emissionStrength: 3 })],
            ["unlit", 1, Mat.lit({ fill: "#ffffff", lighting: { type: "unlit" } })],
            ["shaded in WGSL", 1, Mat.shader("fn shade(in: SurfaceIn) -> vec4f { return vec4f(1.0); }")],
        ] as const) {
            const off = await one.draw(scene(material)), on = await one.draw(scene(material).indirect({ reach: 0.58 }));
            let [sum, count] = [0, 0];
            for (let i = 0; i < on.length; i += 4) if (off[i]! < 8 && on[i + 3]! > 0) { sum += linear(on[i]!); count++; }
            // Traced, one bounce as far as that: 0.026 for the sign of three times white.
            expect(sum / count, name).toBeGreaterThan((0.026 / 3) * bright * 0.5);
        }
        one.free();
    });

    it("leaves no loose squares of light around a small bulb", async () => {
        const one = lab(480);
        const boxes: Box[] = [{ lo: [-3, -0.1, -3], hi: [3, 0, 3] }, { lo: [-3, 0, -1.6], hi: [3, 3, -1.5] }];
        const jump = async (indirect: boolean) => {
            const seen: number[][] = [];
            for (let step = 0; step < 12; step++) {
                const turn = (78 + step * 0.1) * (Math.PI / 180);
                const px = await one.draw(shown(boxes, { position: [5.77 * Math.cos(turn), 2.25, 5.77 * Math.sin(turn)], target: [0, 0.6, 0], fov: 27 })
                    .draw(new Graphics3D().sphere({ radius: 0.04, position: [0, 0.6, -1.2], material: Mat.lit({ fill: "#000000", emission: "#ffcc88", emissionStrength: 40 }) }))
                    .light({ type: "ambient", intensity: 0.05 }).indirect(indirect));
                const squares = new Array<number>(3600).fill(0);
                for (let y = 0; y < 480; y++) for (let x = 0; x < 480; x++) squares[(y >> 3) * 60 + (x >> 3)]! += px[(y * 480 + x) * 4]! / 64;
                seen.push(squares);
            }
            let most = 0;
            for (let k = 1; k < 11; k++) seen[k]!.forEach((v, i) => { most = Math.max(most, Math.abs(seen[k + 1]![i]! - 2 * v + seen[k - 1]![i]!)); });
            return most;
        };
        expect(await jump(true)).toBeLessThan(2 * (await jump(false)));
        one.free();
    });

    it("moves evenly from its own reach to a written one", async () => {
        const one = lab(240);
        const sums: number[] = [];
        for (let k = 0; k <= 10; k++) {
            const t = k / 10, moving = { reach: 0.3 * t, ownReach: 1 - t };
            const px = await one.draw(all(shown(ON_A_PLANE, { position: [2, 2.5, 4], target: [0, 0.3, 0], fov: 40 })).indirect(moving));
            sums.push(px.reduce((sum, v) => sum + v, 0));
        }
        const steps = sums.slice(1).map((v, k) => Math.abs(v - sums[k]!)).sort((a, b) => a - b);
        expect(steps[9]!).toBeLessThan(2 * steps[4]!);
        const own = await one.draw(all(shown(ON_A_PLANE, { position: [2, 2.5, 4], target: [0, 0.3, 0], fov: 40 })).indirect(true));
        expect(own.reduce((sum, v) => sum + v, 0)).toBe(sums[0]);
        one.free();
    });

    it("stands still while the camera pans", async () => {
        const one = lab(N);
        const boxes = ON_A_PLANE, eye: Rgb = [2, 2.5, 4];
        // One point on the ground beside the box, and one further out, through eight steps of a third of a pixel.
        const points: Rgb[] = [[0.65, 0, 0.2], [0.2, 0, 0.7], [0.9, 0, 0.9]];
        const seen: number[][] = points.map(() => []);
        for (let step = 0; step < 8; step++) {
            const target: Rgb = [step * 0.0018, 0.3, 0];
            const px = await one.draw(all(shown(boxes, { position: eye, target, fov: 40 })).indirect({ reach: 1, bounce: 0 }));
            const f = unit(add(target, eye, -1)), r = unit(cross(f, [0, 1, 0])), u = cross(r, f), k = Math.tan(Math.PI / 9);
            const dot = (a: Rgb, b: Rgb) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
            points.forEach((p, i) => {
                const to = add(p, eye, -1), z = dot(to, f);
                const x = Math.floor(((dot(to, r) / z / k + 1) / 2) * N), y = Math.floor(((1 - dot(to, u) / z / k) / 2) * N);
                seen[i]!.push(px[(y * N + x) * 4]!);
            });
        }
        for (const s of seen) expect(Math.max(...s) - Math.min(...s), s.join(" ")).toBeLessThanOrEqual(3);
        one.free();
    });

    const room = (k = 0) => shown(RED_WALL, { position: [-2.5 + k, 2, 5], target: [0.6, 0.8, 0], fov: 40 }, (fill) => Mat.lit({ fill, roughness: 0.5 }))
        .environment(Env.studio()).light({ type: "sun", intensity: 0.4, ...sunAt([-1, 3, 2]) }).shadows(true).indirect(true);

    it("is the same whichever frames came before", async () => {
        const one = lab(240);
        const first = await one.draw(room());
        await one.draw(room(0.7));
        expect(Buffer.compare(await one.draw(room()), first)).toBe(0);
        one.free();
    });

    it("means the same in one draw as in the 32 of an export", async () => {
        const one = lab(240);
        const still = await one.draw(room());
        const sum = new Float64Array(still.length);
        const spread = (i: number, base: number) => { let [f, r] = [1, 0]; for (let n = i + 1; n > 0; n = Math.floor(n / base)) { f /= base; r += f * (n % base); } return r; };
        for (let i = 0; i < 32; i++) {
            const sample = { jitterX: spread(i, 2) - 0.5, jitterY: spread(i, 3) - 0.5, lensX: 0, lensY: 0, lightX: spread(i, 5) * 2 - 1, lightY: spread(i, 7) * 2 - 1 } as Subframe;
            (await one.draw(room(), {}, undefined, sample)).forEach((v, k) => { sum[k]! += v / 32; });
        }
        let [apart, bias] = [0, 0];
        still.forEach((v, k) => { apart += Math.abs(v - sum[k]!) / still.length; bias += (v - sum[k]!) / still.length; });
        expect(apart).toBeLessThan(1);
        expect(Math.abs(bias)).toBeLessThan(0.3);
        one.free();
    });

    it("leaves the empty page beside a row of bars clean", async () => {
        const one = lab(600, "#ffffff");
        const bars = () => ["#4f8ef7", "#f7b84f", "#e2556b", "#4fc79a", "#9a6bf0"].reduce((g, fill, i) => g.box({
            width: 0.6, height: 0.6 + 0.4 * i, depth: 0.6, position: [-1.8 + i * 0.8, 0.3 + 0.2 * i, 0], material: matt(fill),
        }), new Graphics3D());
        const scene = () => all(new Scene3D().perspective({ position: [2.25, 3.4, 6.18], target: [0, 1, 0], fov: 40 }).tone({ mapping: "none" })).ground(0).draw(bars()).indirect(true);
        const still = await one.draw(scene()), sum = new Float64Array(still.length);
        for (let i = 0; i < 32; i++) {
            const turn = (n: number) => ((i + 0.5) * n) % 1;
            const sample = { jitterX: 0, jitterY: 0, lensX: 0, lensY: 0, lightX: turn(0.7549) * 2 - 1, lightY: turn(0.5698) * 2 - 1 } as Subframe;
            (await one.draw(scene(), {}, undefined, sample)).forEach((v, k) => { sum[k]! += v / 32; });
        }
        let [worst, over, page] = [0, 0, 0];
        for (let i = 0; i < still.length; i += 4) {
            if (Math.min(sum[i]!, sum[i + 1]!, sum[i + 2]!) < 254) continue;
            const off = Math.abs(still[i]! - sum[i]!);
            worst = Math.max(worst, off);
            if (off > 2) over++;
            page++;
        }
        expect(page).toBeGreaterThan(100_000);
        expect(worst).toBeLessThanOrEqual(4);
        expect(over / page).toBeLessThan(1e-4);
        one.free();
    });

    it("costs nothing where it is off, and gives back what it held", async () => {
        const one = lab(240);
        const INDIRECT = ["r3d-wide", "r3d-far-sides", "r3d-gather", "r3d-even"];
        await one.draw(room().indirect(false));
        const bare = one.stats();
        expect(one.passes().filter((p) => INDIRECT.includes(p))).toEqual([]);
        await one.draw(room());
        expect(one.stats().targets3dMiB).toBeGreaterThan(bare.targets3dMiB!);
        for (const off of [false, { strength: 0 }]) {
            await one.draw(room().indirect(off));
            await one.draw(room().indirect(off));
            expect(one.stats().targets3dMiB).toBe(bare.targets3dMiB);
        }
        one.free();
    });

    it("leaves the dark table under a pale or a metal ball darker, not lit by what the table hides from the ball", async () => {
        const one = lab(240);
        for (const metalness of [0, 1]) {
            const scene = (indirect: boolean) => all(new Scene3D().perspective({ position: [0, 2, 5], target: [0, 0.4, 0], fov: 40 }).tone({ mapping: "none" }))
                .environment(Env.studio({ intensity: 0.6 })).ground(false).indirect(indirect)
                .draw(new Graphics3D().box({ width: 12, height: 0.5, depth: 12, position: [0, -0.25, 0], material: Mat.lit({ fill: "#5a3a22", roughness: 0.6 }) })
                    .sphere({ radius: 0.6, position: [0, 0.6, 0], material: Mat.lit({ fill: "#e8e8e8", metalness, roughness: 0.2 }) }));
            const off = await one.draw(scene(false)), on = await one.draw(scene(true));
            // Down the middle, from the ball's foot on.
            for (const y of [158, 164, 170]) for (const c of [0, 1, 2]) {
                const i = (y * 240 + 120) * 4 + c;
                expect(on[i]!, `metalness ${metalness}, row ${y}, channel ${c}: ${off[i]}`).toBeLessThanOrEqual(off[i]! - (y === 158 && c === 1 ? 3 : 0));
            }
        }
        one.free();
    });

    it("leaves dark what an occlusion picture hides, whatever stands near", async () => {
        const one = lab(240);
        const hides = picture(4, () => [0, 0, 0]);
        // A wall of metal, and a bright board that stands out of it.
        const scene = (indirect: boolean, occlusion?: typeof hides) => all(new Scene3D().perspective({ position: [0.6, 0.4, 5], target: [0, 0, 0], fov: 30 }).tone({ mapping: "none" }))
            .indirect(indirect)
            .draw(new Graphics3D().box({ width: 6, height: 4, depth: 0.2, position: [0, 0, -0.1], material: Mat.lit({ fill: "#d9b36a", metalness: 1, roughness: 0.6, maps: { occlusion } }) })
                .box({ width: 4, height: 0.1, depth: 1, position: [0, 0, 0.5], material: Mat.lit({ fill: "#ffffff", lighting: { type: "unlit" } }) }));
        const above = (100 * 240 + 120) * 4;
        const added = async (occlusion?: typeof hides) => (await one.draw(scene(true, occlusion)))[above]! - (await one.draw(scene(false, occlusion)))[above]!;
        expect(await added()).toBeGreaterThan(20);
        expect(Math.abs(await added(hides))).toBeLessThanOrEqual(1);
        one.free();
    });

    it("adds nothing to a mirror, which shows what stands on it", async () => {
        const one = lab(240);
        const scene = (indirect: boolean) => all(new Scene3D().perspective({ position: [0, 2, 5], target: [0, 0.4, 0], fov: 40 }).tone({ mapping: "none" }))
            .indirect(indirect)
            .draw(new Graphics3D().box({ width: 12, height: 0.5, depth: 12, position: [0, -0.25, 0], material: Mat.lit({ fill: "#808080", metalness: 1, roughness: 0.1, mirror: { amount: 1 } }) })
                .sphere({ radius: 0.6, position: [0, 0.6, 0], material: matt("#ffffff") }));
        const off = await one.draw(scene(false)), on = await one.draw(scene(true));
        // Beside the ball's foot, past its image: the floor there mirrors nothing.
        for (const x of [40, 60, 180, 200]) {
            const i = (150 * 240 + x) * 4;
            expect(Math.abs(on[i]! - off[i]!), `at ${x}`).toBeLessThanOrEqual(1);
        }
        one.free();
    });

    it("takes a floor of the scene's own for the ground, whether or not a light casts", async () => {
        const one = lab(240, "#ffffff");
        const scene = (ground: boolean, floor: number) => all(shown([{ lo: [-floor, -0.04, -floor], hi: [floor, 0, floor] }, { lo: [-0.9, 0, -0.9], hi: [0.9, 1, 0.9] }], { position: [0, 4, 7], target: [0, 0, 0], fov: 45 })).indirect({ reach: 2 }).ground(ground);
        for (const shadows of [false, true]) {
            const lit = (s: Scene3D) => one.draw(shadows ? s.shadows("medium").light({ type: "sun", intensity: 0.7, ...sunAt([2, 4, 1]), shadow: true }) : s);
            expect(most(await lit(scene(true, 1)), await lit(scene(false, 1))), `shadows ${shadows}`).toBe(0);
            // A plate that things stand out over is none.
            expect(most(await lit(scene(true, 0.7)), await lit(scene(false, 0.7)))).toBeGreaterThan(10);
        }
        one.free();
    });

    it("darkens the unseen ground where a thing touches it, whether or not a light casts", async () => {
        const one = lab(240, "#ffffff");
        const scene = () => new Scene3D().perspective({ position: [0, 2, 5], target: [0, 0.3, 0], fov: 40 }).ground(0).light({ type: "ambient", intensity: 0.8 })
            .draw(new Graphics3D().box({ width: 1.4, height: 1, depth: 1.4, position: [0, 0.5, 0], material: matt("#ffffff") }));
        const px = await one.draw(scene().indirect({ bounce: 0 }));
        // The page in front of the box: darkest at it, and less further off.
        const cover = [162, 172, 182, 230].map((y) => 255 - px[(y * 240 + 120) * 4]!);
        expect(cover[0]).toBeGreaterThan(20);
        for (let i = 1; i < cover.length; i++) expect(cover[i], cover.join(" ")).toBeLessThanOrEqual(cover[i - 1]!);
        expect(cover[3]).toBeLessThan(6);
        one.free();
    });
});
