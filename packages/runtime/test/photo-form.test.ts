import { describe, expect, it } from "vitest";
import { sourceHash } from "../../renderer/scripts/embed-photo-wasm.mjs";
import { bundle } from "../src/photo-form/bundle";
import { bodyOf, formOf, moved, relieved, renewed, sized } from "../src/photo-form/form";
import { matrixOf, type Lens } from "../src/photo-form/lens";
import { Loops } from "../src/photo-form/loops";
import { SOURCE_HASH } from "../src/photo-form/loops.wasm";
import { normalsOf, type Mesh } from "../src/photo-form/mesh";
import { tightened, unlikeWall } from "../src/photo-form/outline";
import { sightOf } from "../src/photo-form/raster";
import { boundsOf, filled, surfaceOf, volumeOf } from "../src/photo-form/volume";
import { dice, lensAt, offBy, photosOf, reachOfHead, reachOfStone, shaped } from "./photo-form.fixtures";

const pixelOf = (lens: Lens, p: readonly number[]): [number, number] => {
    const m = matrixOf(lens), row = (r: number) => m[r] * p[0] + m[r + 1] * p[1] + m[r + 2] * p[2] + m[r + 3];
    return [row(0) / row(8), row(4) / row(8)];
};

const turns = (lenses: readonly Lens[]) => lenses.map(({ forward: f }) => (Math.atan2(-f[0], -f[2]) - Math.atan2(-lenses[0].forward[0], -lenses[0].forward[2])) * (180 / Math.PI));

describe("form from photos", () => {
    it("has its loops built from the crate as it is (packages/renderer/scripts/build-photo-wasm.sh)", () => {
        expect(SOURCE_HASH).toBe(sourceHash());
    });

    it("turns a mesh into cubes and back", () => {
        const cell = 0.05, ball = volumeOf([-1, -1, -1], [1, 1, 1], cell);
        for (let k = 0, i = 0; k < ball.nz; k++) for (let j = 0; j < ball.ny; j++) for (let l = 0; l < ball.nx; l++, i++) ball.data[i] = Math.max(0, Math.min(1, 0.5 + (0.9 - Math.hypot(ball.origin[0] + l * cell, ball.origin[1] + j * cell, ball.origin[2] + k * cell)) / cell));
        const mesh = surfaceOf(ball), normal = normalsOf(mesh);
        for (let i = 0; i < mesh.at.length; i += 3) expect(normal[i] * mesh.at[i] + normal[i + 1] * mesh.at[i + 1] + normal[i + 2] * mesh.at[i + 2]).toBeGreaterThan(0);
        expect(boundsOf(mesh.at).max[1]).toBeCloseTo(0.9, 1);
        const again = filled(mesh, volumeOf([-1, -1, -1], [1, 1, 1], cell), 3), size = again.data.reduce((a, b) => a + b) * cell ** 3;
        expect(size / ((4 / 3) * Math.PI * 0.9 ** 3)).toBeCloseTo(1, 1);
    });

    it("corrects cameras by what several photos show, though one spot in twenty is wrong", () => {
        const roll = dice(), at = [0, 0.52, 0.77, 1.04], size = { width: 800, height: 1500, focal: 3400 };
        const truth = at.map((a) => lensAt(a, 0.02, size)), given = at.map((a) => lensAt(a + roll() * 0.03, 0.02 + roll() * 0.01, { ...size, focal: 3300, at: [roll() * 0.02, roll() * 0.02, roll() * 0.02] }));
        const spots = Array.from({ length: 400 }, (_, i) => {
            const p = [roll() * 0.5, roll() * 1.7, roll() * 0.4], off = i % 20 === 0 ? 8 : 0.3;
            return { at: p.map((v) => v + roll() * 0.02) as [number, number, number], within: 0.5, pixels: truth.map((lens) => { const [u, v] = pixelOf(lens, p); return roll() > 0.3 ? null : ([u + off * roll(), v + off * roll()] as [number, number]); }) };
        }).filter((spot) => spot.pixels.filter(Boolean).length > 1);
        const { lenses, before, after } = bundle(given, spots, { shared: true });
        expect(before).toBeGreaterThan(2);
        expect(after).toBeLessThan(0.15);
        turns(lenses).forEach((a, i) => expect(Math.abs(a - turns(truth)[i])).toBeLessThan(0.05));
    });

    const turned = (degrees: readonly number[], size = {}) => degrees.map((a) => lensAt((a * Math.PI) / 180, 0.05, size));

    it("finds a stone's body in four photos 15 degrees apart", async () => {
        const photos = photosOf(shaped(reachOfStone), turned([0, 15, 30, 45])), body = bodyOf(await Loops.load(), photos.map((p) => sized(p, 4, 1.8)), () => {});
        // A pixel of the photos as they are; the body is worked out at a quarter of that.
        expect(offBy(body, reachOfStone, 0.39, 0.00444).half).toBeLessThan(1.2);
    }, 30_000);

    it("puts the body where the thing is, and no deeper than it, though two photos leave its depth open", async () => {
        const truth = shaped(reachOfStone), photos = photosOf(truth, turned([-8, 8])), body = bodyOf(await Loops.load(), photos.map((p) => sized(p, 4, 1.8)), () => {});
        const is = boundsOf(body.at), should = boundsOf(truth.at);
        expect(Math.abs(is.max[2] - should.max[2])).toBeLessThan(0.05);
        expect(is.max[0] - is.min[0]).toBeGreaterThan(0.9 * (should.max[0] - should.min[0]));
        expect(is.min[2]).toBeGreaterThan(should.min[2] - 0.1);
        expect(is.min[2]).toBeLessThan(0);
    }, 30_000);

    it("does not take a thing's own pattern for form where depths tell the surface", async () => {
        // The speckled stone as it is: light and dark have nothing to add.
        const lenses = turned([-15, 0, 15]), truth = shaped(reachOfStone, 0.012), { mesh, sure } = relieved(await Loops.load(), truth, photosOf(shaped(reachOfStone), lenses), () => {}), is = normalsOf(mesh), off: number[] = [];
        for (let i = 0; i < sure.length; i++) {
            const [x, y, z] = mesh.at.subarray(i * 3, i * 3 + 3), e = 0.004, level = (a: number, b: number, c: number) => Math.hypot(a, b, c) - reachOfStone(a, b, c);
            if (sure[i] < 0.6) continue;
            const should = [level(x + e, y, z) - level(x - e, y, z), level(x, y + e, z) - level(x, y - e, z), level(x, y, z + e) - level(x, y, z - e)], long = Math.hypot(...should);
            off.push((Math.acos(Math.min(1, should.reduce((s, v, c) => s + (v / long) * is[i * 3 + c], 0))) * 180) / Math.PI);
        }
        expect(off.length).toBeGreaterThan(5000);
        expect(off.sort((a, b) => a - b)[off.length >> 1]).toBeLessThan(2.5);
    }, 120_000);

    it("moves a form given to start with to the photos, and what none shows goes along as it is", async () => {
        // Larger, without the stone's dents, and with a knob behind.
        const knob = (x: number, y: number, z: number) => { const l = Math.hypot(x, y, z) || 1; return 0.12 * Math.exp((-z / l - 1) * 40); };
        const start = shaped((x, y, z) => 0.66 + 0.18 * (y / (Math.hypot(x, y, z) || 1)) ** 2 + knob(x, y, z));
        const photos = photosOf(shaped(reachOfStone), turned([0, 15, 30, 45])), to = moved(await Loops.load(), start, photos.map((p) => sized(p, 4, 1.8)), () => {});
        expect(offBy(start, reachOfStone, 0.39, 0.00444).half).toBeGreaterThan(6);
        expect(offBy(to, reachOfStone, 0.39, 0.00444).half).toBeLessThan(1.5);
        const back = (mesh: Mesh, up: number) => { let far = 0; for (let i = 0; i < mesh.at.length; i += 3) { const [x, y, z] = mesh.at.subarray(i, i + 3); if (z < 0 && Math.hypot(x, y - up) < 0.06) far = Math.max(far, -z); } return far; };
        const rises = (mesh: Mesh) => back(mesh, 0) - (back(mesh, 0.3) + back(mesh, -0.3)) / 2;
        expect(rises(to)).toBeGreaterThan(rises(start) * 0.7);
    }, 30_000);

    it("tightens an outline drawn too wide, and leaves open what was cut off and is not like the wall beside it", () => {
        const width = 1000, height = 800, roll = dice(3), data = new Uint8Array(width * height * 4), at = (x: number, y: number) => y * width + x;
        const dark = (x: number, y: number) => x >= 590 && x < 600 && y >= 300 && y < 380, box = (right: number, out = 0) => Uint8Array.from({ length: width * height }, (_, i) => Number(i % width >= 300 - out && i % width < right + out && i >= (200 - out) * width && i < (600 + out) * width));
        const body = box(600);
        for (let i = 0; i < width * height; i++) data.set([0, 1, 2, 3].map((c) => (c === 3 ? 255 : (dark(i % width, Math.floor(i / width)) ? 38 : body[i] ? 190 : 62) + 3 * roll())), i * 4);
        const { inside } = tightened({ width, height, data }, [[[294, 194], [606, 194], [606, 606], [294, 606]]]);
        for (const y of [250, 450, 550]) { expect(inside.data[at(604, y)]).toBe(0); expect(inside.data[at(596, y)]).toBe(1); }
        // As it comes out where the thing is as dark as the wall is further off.
        const eaten = box(600).map((v, i) => (v && !dark(i % width, Math.floor(i / width)) ? 1 : 0)), open = unlikeWall({ width, height, data }, eaten, box(600, 6));
        expect(open[at(596, 340)]).toBe(1);
        for (const y of [250, 450, 550]) expect(open[at(604, y)]).toBe(0);
    });

    it("moves a block that is off as a whole to the outlines, no further out on one side than on the other", async () => {
        const photos = [0, 1].map((side) => {
            const lens: Lens = { width: 400, height: 300, eye: side ? [12, 0, 0] : [0, 0, 12], forward: side ? [-1, 0, 0] : [0, 0, -1], right: side ? [0, 0, -1] : [1, 0, 0], up: [0, 1, 0], focal: 600, cx: 200, cy: 150 };
            const data = Float32Array.from({ length: 400 * 300 }, (_, i) => Number(Math.abs((i % 400) - 199.5) < (side ? 25 : 50) && Math.abs(Math.floor(i / 400) - 149.5) < 50)), inside = { width: 400, height: 300, data };
            return sized({ name: String(side), lens, inside, gray: inside, hidden: null }, 1, 1.8);
        });
        const fit = (mesh: Mesh) => photos.map(({ lens, inside }) => {
            const { depth } = sightOf(mesh, lens), count = (is: (a: boolean, b: boolean) => boolean) => depth.reduce((s, d, i) => s + Number(is(d < Infinity, inside.data[i] > 0.5)), 0);
            return count((a, b) => a && b) / count((a, b) => a || b);
        });
        const block = renewed({ mesh: shaped((x, y, z) => Math.hypot(x, y, z) * Math.min(0.75 / Math.abs(x), 0.75 / Math.abs(y), 0.4 / Math.abs(z)), 0.02), cell: 0.02 });
        const start = { at: block.at.map((v, i) => v * 1.4 + (i % 3 === 0 ? 0.04 : 0)), index: block.index };
        expect(Math.max(...fit(start))).toBeLessThan(0.93);
        expect(Math.min(...fit(moved(await Loops.load(), start, photos, () => {})))).toBeGreaterThan(0.96);
    }, 60_000);

    // MEASURE=1 vitest run test/photo-form.test.ts : minutes, and prints how far every step is from the truth.
    it.runIf(process.env.MEASURE)("is measured on known forms", async () => {
        const size = { width: 640, height: 800, focal: 1500 }, pixel = 4 / size.focal;
        for (const [name, reach, marble] of [["stone", reachOfStone, false], ["head, turned before a lamp", reachOfHead, true]] as const) for (const degrees of [[-15, 0, 15, 30], [-15, 15, 30, 45], [-30, 0, 30], [-45, 0, 45], [-90, 0, 90]]) {
            const photos = photosOf(shaped(reach, 0.008), turned(degrees, size), { marble });
            const rows: string[] = [], from = performance.now();
            await formOf({ photos, exact: true, tell: (what, now) => { if (now) { const { half, most } = offBy(now, reach, 0, pixel); rows.push(`${what} ${half.toFixed(2)}/${most.toFixed(1)}`); } } });
            console.log(`${name}, ${degrees.join(" ")} degrees, ${((performance.now() - from) / 1000).toFixed(0)} s: ${rows.filter((r) => /^(coarse|full|fine)/.test(r)).join(", ")} px`);
        }
    }, 900_000);
});
