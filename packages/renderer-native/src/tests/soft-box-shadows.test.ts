import { describe, expect, it } from "vitest";
import { Graphics3D, Mat, Scene3D, subframeSamples, type SoftBoxLight3D, type Subframe } from "@motionscript/core";
import { adapter, lab, linear, type Rgb } from "./lab.js";

/** A soft box's shadow, held against rays to a grid of points on it. */

const N = 80, WIDE = 1.6;
const dot = (a: Rgb, b: Rgb) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: Rgb, b: Rgb): Rgb => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Rgb, b: Rgb): Rgb => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Rgb): Rgb => { const l = Math.hypot(...a); return [a[0] / l, a[1] / l, a[2] / l]; };
const flat = [-90, 0, 0] as const;
const matt = (fill: string) => Mat.lit({ fill, roughness: 1 });

interface Block { size: Rgb; at: Rgb }
interface Panel { position: Rgb; target: Rgb; width: number; height: number }
type Lab = ReturnType<typeof lab>;

/** The share of a panel's light that reaches the floor at `p` past `block`; none where little would. */
function truth(p: Rgb, { position, target, width, height }: Panel, { size, at }: Block): number | null {
    const back = unit(sub(position, target)), side = unit(cross([0, 1, 0], back)), up = cross(back, side), n = 24;
    let all = 0, seen = 0;
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
        const x = ((i + 0.5) / n - 0.5) * width, y = ((j + 0.5) / n - 0.5) * height;
        const to = sub([position[0] + side[0] * x + up[0] * y, position[1] + side[1] * x + up[1] * y, position[2] + side[2] * x + up[2] * y], p);
        const square = dot(to, to), sends = (Math.max(to[1], 0) * Math.max(dot(to, back), 0)) / (square * square);
        let near = 0, far = 1;
        for (let c = 0; c < 3; c++) {
            const one = (at[c]! - size[c]! / 2 - p[c]!) / to[c]!, two = (at[c]! + size[c]! / 2 - p[c]!) / to[c]!;
            near = Math.max(near, Math.min(one, two));
            far = Math.min(far, Math.max(one, two));
        }
        all += sends;
        if (far <= near) seen += sends;
    }
    return all > 0 ? seen / all : null;
}

async function exported(one: Lab, scene: () => Scene3D, count: number): Promise<Float32Array> {
    const sum = new Float32Array(N * N);
    for (const s of subframeSamples(count) as Subframe[]) {
        const px = await one.draw(scene(), {}, undefined, s, count);
        for (let i = 0; i < sum.length; i++) sum[i] += linear(px[i * 4]!) / count;
    }
    return sum;
}
const light = (px: Uint8Array) => Float32Array.from({ length: N * N }, (_, i) => linear(px[i * 4]!));
const mean = (all: number[]) => all.reduce((a, v) => a + v, 0) / Math.max(all.length, 1);

describe.skipIf(!adapter)("a soft box's shadow", { timeout: 600_000 }, () => {
    const cases: Record<string, { panel: Panel; block: Block }> = {
        "of a tin beside a low one": { panel: { position: [-0.75, 0.25, 0.35], target: [0, 0.1, 0], width: 0.5, height: 0.9 }, block: { size: [0.07, 0.2, 0.07], at: [0, 0.1, 0] } },
        "of one half under the floor": { panel: { position: [-0.75, 0.05, 0.35], target: [0, 0.05, 0], width: 0.5, height: 0.9 }, block: { size: [0.07, 0.3, 0.3], at: [0, 0.15, 0] } },
        "of a wall beside a low one": { panel: { position: [-0.75, 0.25, 0], target: [0, 0.25, 0], width: 0.5, height: 0.9 }, block: { size: [0.05, 0.6, 0.6], at: [0, 0.3, 0] } },
        "of a key light's": { panel: { position: [-0.7, 0.7, 0.3], target: [0, 0.1, 0], width: 0.4, height: 0.4 }, block: { size: [0.07, 0.2, 0.07], at: [0, 0.1, 0] } },
        "far to its side": { panel: { position: [-0.7, 0.5, 0], target: [1, 0.5, 0], width: 0.3, height: 0.3 }, block: { size: [0.1, 0.4, 0.1], at: [-0.62, 0.2, 0.45] } },
    };
    for (const [name, { panel, block }] of Object.entries(cases)) it(`${name} is as dark as it should be`, async () => {
        const one = lab(N);
        const scene = (shadow: boolean) => new Scene3D()
            .orthographic({ position: [0, 5, 0.001], target: [0, 0, 0], frustumHeight: WIDE }).tone({ mapping: null }).shadows({ quality: "medium" })
            .light({ type: "softBox", intensity: 0.35, shadow, ...panel })
            .draw(new Graphics3D().plane({ width: 8, height: 8, rotation: flat, material: matt("#ffffff") })
                .box({ width: block.size[0], height: block.size[1], depth: block.size[2], position: block.at, material: matt("#000000"), shadow: { receive: false } }));
        const open = light(await one.draw(scene(false)));
        for (const [kind, got] of Object.entries({ preview: light(await one.draw(scene(true))), export: await exported(one, () => scene(true), 64) })) {
            const off: number[] = [], dark: [number[], number[]] = [[], []];
            for (let i = 0; i < N * N; i++) {
                const x = (((i % N) + 0.5) / N - 0.5) * WIDE, z = ((Math.floor(i / N) + 0.5) / N - 0.5) * WIDE;
                const beside = (at: number, c: 0 | 2) => Math.abs(at - block.at[c]) > block.size[c] / 2 + 0.03;
                // Not the block itself, nor what is under the panel, nor what it hardly lights.
                if (open[i]! < 0.02 || !(beside(x, 0) || beside(z, 2)) || Math.abs(dot(sub([x, 0, z], panel.position), unit(sub(panel.target, panel.position)))) < 0.08) continue;
                const real = truth([x, 0, z], panel, block);
                if (real === null) continue;
                const v = got[i]! / open[i]!;
                off.push(Math.abs(v - real));
                if (real < 0.3) { dark[0].push(real); dark[1].push(v); }
            }
            expect(dark[0].length, `${kind}: how much is dark`).toBeGreaterThan(10);
            expect(mean(off), `${kind}, everywhere`).toBeLessThan(kind === "preview" ? 0.03 : 0.04);
            expect(Math.abs(mean(dark[1]) - mean(dark[0])), `${kind}, where it is dark: ${mean(dark[1])} for ${mean(dark[0])}`).toBeLessThan(0.08);
        }
        one.free();
    });

    /** Two rooms without a roof, seen from above; the light is at a window of the far one. */
    const rooms = (partition = true) => {
        const g = new Graphics3D(), wall = matt("#d8d8d8");
        for (const [w, h, d, x, y, z] of [[5, 0.1, 7, 2.5, -0.05, 0.5], [0.1, 2.6, 7, -0.06, 1.3, 0.5], [5, 2.6, 0.1, 2.5, 1.3, -3], ...(partition ? [[5, 2.6, 0.1, 2.5, 1.3, 0.3]] : [])] as number[][])
            g.box({ width: w!, height: h!, depth: d!, position: [x!, y!, z!], material: wall });
        return new Scene3D().orthographic({ position: [2.5, 10, 0.501], target: [2.5, 0, 0.5], frustumHeight: 7 }).tone({ mapping: null }).shadows({ quality: "medium" })
            .light({ type: "softBox", intensity: 1.5, position: [0.03, 1.4, -1], target: [2, 1.4, -1], width: 1.2, height: 1.3 }).draw(g);
    };
    /** The brightest of the near room's floor, clear of its walls, of 255. */
    const floor = (at: (i: number) => number) => {
        let most = 0;
        for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
            const wx = ((x + 0.5) / N) * 7 - 1, wz = ((y + 0.5) / N) * 7 - 3;
            if (wx > 0.2 && wx < 4.8 && wz > 0.6 && wz < 3.8) most = Math.max(most, at(y * N + x));
        }
        return most;
    };

    it("keeps its light out of the room next door", async () => {
        const one = lab(N);
        const px = await one.draw(rooms());
        expect(floor((i) => px[i * 4]!)).toBeLessThan(8);
        const open = await one.draw(rooms(false));
        expect(floor((i) => open[i * 4]!)).toBeGreaterThan(80);
        const sum = await exported(one, () => rooms(), 64);
        expect(floor((i) => sum[i]!)).toBeLessThan(linear(2.5));
        one.free();
    });

    it("begins where a thing touches the ground, under a wide one too", async () => {
        const one = lab(N);
        const scene = (shadow: boolean) => new Scene3D()
            .orthographic({ position: [-6, 4, -3], target: [0, 0.15, 0], frustumHeight: 1.2 }).tone({ mapping: null }).shadows({ quality: "medium" })
            .light({ type: "softBox", intensity: 0.8, position: [1.5, 1.2, 1], target: [0, 0.2, 0], width: 1, height: 1, shadow })
            .draw(new Graphics3D().plane({ width: 8, height: 8, rotation: flat, material: matt("#ffffff") }).box({ width: 0.4, height: 0.4, depth: 0.4, position: [0, 0.2, 0], material: matt("#404040") }));
        const real = await exported(one, () => scene(true), 64), px = light(await one.draw(scene(true)));
        const dark = [...real.keys()].filter((i) => real[i]! < linear(12));
        expect(dark.length).toBeGreaterThan(50);
        expect(dark.filter((i) => px[i]! > linear(40)).length / dark.length).toBeLessThan(0.03);
        one.free();
    });

    it("doesn't jump as what casts it sinks into the floor", async () => {
        const one = lab(N);
        const seen: Float32Array[] = [];
        for (let i = 0; i < 24; i++) seen.push(light(await one.draw(new Scene3D()
            .orthographic({ position: [0, 5, 3], target: [0, 0.2, 0], frustumHeight: 2.4 }).tone({ mapping: null }).shadows({ quality: "medium" })
            .light({ type: "softBox", intensity: 0.6, position: [-1.2, 1.2, 0.8], target: [0, 0.2, 0], width: 0.6, height: 0.6 })
            .draw(new Graphics3D().plane({ width: 6, height: 6, rotation: flat, material: matt("#ffffff") }).sphere({ radius: 0.3, segments: 48, position: [0, 0.31 - 0.002 * i, 0], material: matt("#808080") })))));
        const steps = seen.slice(1).map((a, k) => mean([...a].map((v, i) => Math.abs(v - seen[k]![i]!))));
        const usual = [...steps].sort((a, b) => a - b)[Math.floor(steps.length / 2)]!;
        expect(Math.max(...steps), steps.map((v) => (v * 1e4).toFixed(2)).join(" ")).toBeLessThan(2 * usual + 1e-4);
        one.free();
    });

    // A plate over a floor, which it shades wide and softly, and a post that stands on it.
    const plate = (x = 0, box: Partial<SoftBoxLight3D> = {}) => new Scene3D()
        .orthographic({ position: [0, 5, 3], target: [0, 0, 0], frustumHeight: 2.4 }).tone({ mapping: null }).shadows({ quality: "medium" })
        .light({ type: "softBox", intensity: 0.6, position: [-0.8, 1.4, 0.5], target: [0, 0.1, 0], width: 1, height: 1, ...box })
        .draw(new Graphics3D().plane({ width: 8, height: 8, rotation: flat, material: matt("#ffffff") }).box({ width: 0.5, height: 0.03, depth: 0.5, position: [x, 0.5, -0.3], material: matt("#000000") }).box({ width: 0.1, height: 0.3, depth: 0.1, position: [0.6, 0.15, 0.6], material: matt("#000000") }));

    it("has no grain in one draw", async () => {
        const one = lab(N);
        const real = await exported(one, () => plate(), 64), px = light(await one.draw(plate()));
        // How far each point of the floor is from the middle of its neighbours, where they all lie on the floor and none at an edge.
        const rough = (from: Float32Array) => {
            const off: number[] = [];
            for (let y = 1; y < N - 1; y++) for (let x = 1; x < N - 1; x++) {
                const i = y * N + x, about = [i - 1, i + 1, i - N, i + N];
                if ([i, ...about].every((k) => real[k]! > 0.02) && about.every((k) => Math.abs(real[k]! - real[i]!) < 0.03)) off.push(Math.abs(from[i]! - mean(about.map((k) => from[k]!))));
            }
            return mean(off);
        };
        expect(rough(px) - rough(real)).toBeLessThan(7e-4);
        one.free();
    });

    it("comes out the same whatever was drawn before", async () => {
        const one = lab(N);
        const first = (await one.draw(plate())).slice();
        for (const x of [0.1, 0.2, -0.4]) await one.draw(plate(x));
        expect(await one.draw(plate())).toEqual(first);
        one.free();
    });

    it("has a picture of its own only where one casts", async () => {
        const one = lab(N);
        const passes = async (scene: Scene3D) => { await one.draw(scene); return one.passes().filter((name) => name.startsWith("r3d-panels")); };
        expect(await passes(plate())).not.toEqual([]);
        expect(await passes(plate(0, { shadow: false }))).toEqual([]);
        one.free();
    });

    it("reaches a surface of your own", async () => {
        const one = lab(N);
        const own = Mat.shader("fn surface(in: SurfaceIn) -> Surface { var s = new_surface(in); let l = main_light(in); s.color = vec3f(0.0); s.emission = vec3f(l.shadow); return s; }");
        const scene = (box: Partial<SoftBoxLight3D> = {}) => new Scene3D()
            .orthographic({ position: [0, 5, 0.001], target: [0, 0, 0], frustumHeight: WIDE }).tone({ mapping: null }).shadows({ quality: "medium" })
            .light({ type: "softBox", intensity: 0.5, position: [-0.7, 0.7, 0.3], target: [0, 0.1, 0], width: 0.4, height: 0.4, ...box })
            .draw(new Graphics3D().plane({ width: 8, height: 8, rotation: flat, material: own }).box({ width: 0.2, height: 0.3, depth: 0.2, position: [0, 0.15, 0], material: matt("#000000"), shadow: { receive: false } }));
        const at = (px: ArrayLike<number>, x: number, z: number) => px[Math.floor((z / WIDE + 0.5) * N) * N + Math.floor((x / WIDE + 0.5) * N)]!;
        for (const px of [light(await one.draw(scene())), await exported(one, () => scene(), 16)]) {
            expect(at(px, -0.4, 0.4)).toBeGreaterThan(0.95);
            expect(at(px, 0.13, -0.05)).toBeLessThan(0.05);
            expect(at(px, 0.3, -0.13)).toBeLessThan(0.6);
        }
        expect(one.issues()).toEqual([]);
        one.free();
    });

    it("says so where much of the box is in a wall, and draws no ground of its own beside a floor", async () => {
        const one = lab(N);
        const scene = (x: number, ground: boolean) => new Scene3D()
            .perspective({ position: [6, 1.4, 5], target: [0, 1, 0], fov: 60 }).tone({ mapping: null }).shadows({ quality: "medium" }).environment(null)
            .light({ type: "softBox", position: [x, 1.4, 0], target: [3, 0.4, 0], width: 1, height: 1.6 })
            .draw(new Graphics3D().box({ width: 5, height: 0.1, depth: 5, position: [2, -0.05, 0], material: matt("#ffffff") }).box({ width: 0.2, height: 2.5, depth: 5, position: [-0.4, 1.25, 0], material: matt("#ffffff") }))
            .ground(ground);
        await one.draw(scene(-0.29, true));
        expect(one.issues().map((i) => i.message).join()).toMatch(/much of a soft box is inside a wall/);
        const floored = (await one.draw(scene(0.3, true))).slice();
        expect(one.issues()).toEqual([]);
        expect(floored).toEqual(await one.draw(scene(0.3, false)));
        one.free();
    });
});
