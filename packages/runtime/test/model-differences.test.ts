import { applyMatrix4, outlineOf, type Matrix4 } from "@motionscript/core";
import { describe, expect, it } from "vitest";
import type { GivenCamera3D } from "../src/stage3d/camera";
import { checkCompareOptions3D, compareStage3D, type StagePhoto3D } from "../src/stage3d/compare";
import type { StageHidden3D } from "../src/stage3d/mask-geometry";
import { seenIn, viewOf } from "../src/stage3d/photo-view";
import type { Stage3D, StagePicture3D } from "../src/stage3d/stage";

/** A box: its middle, its sides, and degrees about +y. */
type Block = { at: [number, number, number]; size: [number, number, number]; turn?: number };
type Model = Record<string, Block>;

const SIZE = { width: 480, height: 360 };
const TRUTH: Model = {
    base: { at: [0, 0.1, 0], size: [1.2, 0.2, 0.7] },
    body: { at: [0, 0.6, 0], size: [0.6, 0.8, 0.5] },
    head: { at: [0.1, 1.2, 0.05], size: [0.4, 0.4, 0.4] },
    arm: { at: [0.55, 0.8, 0.1], size: [0.5, 0.16, 0.16] },
    tail: { at: [0, 0.45, -0.55], size: [0.14, 0.14, 0.6] },
};
const camera = (orbit: number, elevation = 14): GivenCamera3D["camera"] => ({ type: "perspective", orbit, elevation, distance: 4.4, target: [0, 0.65, 0], fov: 30 });
const ORBITS = [60, 150, 240, 330];

/** Stands in for the renderer: boxes drawn by their faces, nearest first. */
function stageOf(model: Model): Stage3D {
    const blocks = Object.entries(model).map(([name, { at, size, turn = 0 }], op) => {
        const a = (turn * Math.PI) / 180, world: Matrix4 = [Math.cos(a), 0, -Math.sin(a), 0, 0, 1, 0, 0, Math.sin(a), 0, Math.cos(a), 0, ...at, 1] as unknown as Matrix4;
        const position: number[] = [];
        for (const axis of [0, 1, 2]) for (const side of [-0.5, 0.5]) for (let i = 0; i <= 8; i++) for (let k = 0; k <= 8; k++) {
            const p = [0, 0, 0];
            [p[axis], p[(axis + 1) % 3], p[(axis + 2) % 3]] = [side, i / 8 - 0.5, k / 8 - 0.5];
            position.push(p[0] * size[0], p[1] * size[1], p[2] * size[2]);
        }
        const corners = [-0.5, 0.5].flatMap((x) => [-0.5, 0.5].flatMap((y) => [-0.5, 0.5].map((z) => applyMatrix4(world, { x: x * size[0], y: y * size[1], z: z * size[2] }))));
        const side = (pick: (...v: number[]) => number) => ({ x: pick(...corners.map((c) => c.x)), y: pick(...corners.map((c) => c.y)), z: pick(...corners.map((c) => c.z)) });
        return { name, op, world, position, corners, bounds: { min: side(Math.min), max: side(Math.max) }, color: [40 * (op + 1), 250 - 40 * op, 120] as [number, number, number] };
    });
    const FACES = [[0, 1, 3, 2], [4, 5, 7, 6], [0, 1, 5, 4], [2, 3, 7, 6], [0, 2, 6, 4], [1, 3, 7, 5]].flatMap(([a, b, c, d]) => [[a, b, c], [a, c, d]]);
    const all = (pick: (...v: number[]) => number, end: "min" | "max") => ({ x: pick(...blocks.map((b) => b.bounds[end].x)), y: pick(...blocks.map((b) => b.bounds[end].y)), z: pick(...blocks.map((b) => b.bounds[end].z)) });
    const stage = {
        id: "made up", frame: 0, totalFrames: 1, ...SIZE, camera: null, backdrops: [], unshaped: [], bounds: { min: all(Math.min, "min"), max: all(Math.max, "max") },
        parts: blocks.map(({ op, name, bounds }) => ({ op, nodes: [name], kind: "shape", bounds })),
        colours: () => blocks.map(({ op, color }) => ({ op, color })),
        geometry: (op: number) => ({ worlds: [blocks[op].world], solid: null, position: blocks[op].position }),
        render({ camera: from, width, height }: { camera: GivenCamera3D["camera"]; width: number; height: number }) {
            const view = viewOf({ camera: from }, { width, height }), data = new Uint8Array(width * height * 4), depth = new Float32Array(width * height).fill(Infinity);
            for (let i = 3; i < data.length; i += 4) data[i] = 255;
            for (const { corners, color } of blocks) {
                const seen = corners.map((corner) => seenIn(view, corner)!);
                for (const face of FACES) {
                    const [a, b, c] = face.map((i) => seen[i]), area = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
                    if (Math.abs(area) < 1e-6) continue;
                    for (let y = Math.max(0, Math.floor(Math.min(a.y, b.y, c.y))); y <= Math.min(height - 1, Math.max(a.y, b.y, c.y)); y++) for (let x = Math.max(0, Math.floor(Math.min(a.x, b.x, c.x))); x <= Math.min(width - 1, Math.max(a.x, b.x, c.x)); x++) {
                        const px = x + 0.5, py = y + 0.5, v = ((px - a.x) * (c.y - a.y) - (py - a.y) * (c.x - a.x)) / area, w = ((b.x - a.x) * (py - a.y) - (b.y - a.y) * (px - a.x)) / area;
                        const d = a.depth + v * (b.depth - a.depth) + w * (c.depth - a.depth), i = y * width + x;
                        if (v < 0 || w < 0 || v + w > 1 || d >= depth[i]) continue;
                        depth[i] = d;
                        data.set(color, i * 4);
                    }
                }
            }
            return Promise.resolve({ width, height, data });
        },
    };
    return stage as unknown as Stage3D;
}

/** Photos of `model`, each with its mask and the camera it was taken from, as marks would give it, or as written by hand. */
async function photosOf(model: Model, { orbits = ORBITS, off = 0, hand = false } = {}): Promise<StagePhoto3D[]> {
    const stage = stageOf(model);
    return Promise.all(orbits.map(async (orbit, i): Promise<StagePhoto3D> => {
        const reference: StagePicture3D = await stage.render({ look: "real", camera: camera(orbit), ...SIZE });
        const { mask } = outlineOf({ ...SIZE, parts: reference.data, normals: reference.data }), data = new Uint8Array(mask.data.length * 4);
        mask.data.forEach((on, at) => data.set([on * 255, on * 255, on * 255, 255], at * 4));
        return { name: `p${i}`, reference, mask: { ...SIZE, data }, camera: { size: SIZE, camera: camera(orbit + off * (i % 2 ? -1 : 1), 14 - off / 2), ...(!hand && { within: { direction: 1, distance: 0.02 }, marks: { count: 12, error: 1.5 } }) } };
    }));
}

const each = (change: (block: Block) => Block): Model => Object.fromEntries(Object.entries(TRUTH).map(([name, block]) => [name, change(block)]));
const said = async (model: Model, photos: StagePhoto3D[]) => { const { report, text } = await compareStage3D(stageOf(model), { photos }); return { ...report, text: text.join("\n") }; };

describe("compareStage3D", { timeout: 60_000 }, () => {
    it("says of a model like the subject that they agree", async () => {
        const { whole, differences, text } = await said(TRUTH, await photosOf(TRUTH));
        expect(whole).toBeNull();
        expect(differences).toEqual([]);
        expect(text).toContain("The outlines agree");
        expect(text).toContain("The camera is held by its 12 marks, which are 1.5 px off on average, and was not moved to fit the model");
    });

    it("sees a model that is as a whole too high, too far right, too large or too tall, and does not fit it away", async () => {
        const photos = await photosOf(TRUTH);
        const high = await said(each((b) => ({ ...b, at: [b.at[0], b.at[1] + 0.05, b.at[2]] })), photos);
        expect(high.whole!.by[1]).toBeCloseTo(-0.05, 2);
        expect(high.photos.every((photo) => photo.moved === null && photo.comparison!.overlap < 0.93)).toBe(true);
        expect(high.text).toMatch(/The whole model sits 0\.0\d+ too high, in every photo alike\. Put that right first\./);
        expect(high.text).not.toMatch(/^The outlines agree/m);
        const right = await said(each((b) => ({ ...b, at: [b.at[0] + 0.06, b.at[1], b.at[2]] })), photos);
        expect(right.whole!.by[0]).toBeCloseTo(-0.06, 2);
        const large = await said(each((b) => ({ ...b, at: b.at.map((v) => v * 1.06) as Block["at"], size: b.size.map((v) => v * 1.06) as Block["size"] })), photos);
        expect(large.whole!.scale).toBeCloseTo(1 / 1.06, 2);
        expect(large.text).toMatch(/is [567]% too large/);
        const tall = await said(each((b) => ({ ...b, at: [b.at[0], b.at[1] * 1.08, b.at[2]], size: [b.size[0], b.size[1] * 1.08, b.size[2]] })), photos);
        expect(tall.whole!.height).toBeCloseTo(1 / 1.08, 2);
        expect([high, right, large, tall].flatMap((one) => one.differences)).toEqual([]);
    });

    it("sees one that is turned", async () => {
        const a = (6 * Math.PI) / 180;
        const { whole, text } = await said(each((b) => ({ ...b, turn: 6, at: [b.at[0] * Math.cos(a) + b.at[2] * Math.sin(a), b.at[1], b.at[2] * Math.cos(a) - b.at[0] * Math.sin(a)] })), await photosOf(TRUTH));
        expect(whole!.turn).toBeLessThan(-3);
        expect(text).toMatch(/is turned \d\.?\d*° too far, its front toward \+x/);
    });

    it("tells one part from all of it, and says the one move that every photo sees a side of", async () => {
        const { whole, differences: [first, ...rest] } = await said({ ...TRUTH, arm: { ...TRUTH.arm, at: [0.55, 0.88, 0.2] } }, await photosOf(TRUTH));
        expect(whole).toBeNull();
        expect(first).toMatchObject({ node: "arm", kind: "moved" });
        [0, -0.08, -0.1].forEach((v, i) => expect(Math.abs(first.by[i] - v)).toBeLessThan(0.025));
        expect(rest.map((other) => other.text)).toEqual([]);
        const { differences } = await said({ ...TRUTH, head: { ...TRUTH.head, size: [0.46, 0.46, 0.46] } }, await photosOf(TRUTH));
        expect(differences[0]).toMatchObject({ node: "head", kind: "extra" });
        expect(differences[0].size ?? 1.15).toBeCloseTo(1.15, 1);
    });

    it("says that a part is missing, and not that what is next to it is too small", async () => {
        const { tail: _, ...without } = TRUTH;
        const { differences: [first], text } = await said(without, await photosOf(TRUTH));
        expect(first).toMatchObject({ kind: "missing", lacks: "part" });
        expect(first.at[2]).toBeLessThan(-0.35);
        expect(text).toMatch(/Nothing of the model is at \[.*\], where the subject sticks out .* a part is missing there/);
    });

    it("says of a part the subject does not have to take it out", async () => {
        const { text } = await said({ ...TRUTH, hat: { at: [0.1, 1.75, 0], size: [0.2, 0.2, 0.2] } }, await photosOf(TRUTH));
        expect(text).toMatch(/"hat" stands where the subject has nothing/);
    });

    it("judges nothing where something else hides the subject, and still sees what is wrong beside it", async () => {
        // A thing in front of the left half of every photo, which their masks leave out.
        const photos = (await photosOf(TRUTH)).map((photo) => {
            const mask = photo.mask as StagePicture3D, data = mask.data.map((v, i) => ((i >> 2) % SIZE.width < 215 && i % 4 < 3 ? 0 : v));
            return { ...photo, mask: { ...mask, data } };
        });
        const cut = await said(TRUTH, photos), hidden: StageHidden3D = [{ x: 0, y: 0, width: 120, height: 360 }, [[120, 0], [215, 0], [215, 360], [120, 360]]];
        expect(Math.min(...cut.photos.map(({ comparison }) => comparison!.overlap))).toBeLessThan(0.8);
        const same = await said(TRUTH, photos.map((photo) => ({ ...photo, hidden })));
        expect(same.photos.every(({ comparison, hidden: share }) => comparison!.overlap > 0.99 && share > 0.05 && share < 0.6)).toBe(true);
        expect([same.whole, same.differences]).toEqual([null, []]);
        expect(same.text).toMatch(/\d+% of the model is hidden in it, and was not judged\./);
        const { differences: [first] } = await said({ ...TRUTH, arm: { ...TRUTH.arm, at: [0.55, 0.88, 0.1] } }, photos.map((photo) => ({ ...photo, hidden })));
        expect(first).toMatchObject({ node: "arm", kind: "moved" });
        expect(first.by[1]).toBeCloseTo(-0.08, 1);
        expect(() => checkCompareOptions3D({ photos: [{ ...photos[0], hidden: [{ x: 0, y: 0, width: 480, height: 360 }] }] })).toThrow("All of the subject in");
    });

    it("puts cameras by hand right, unless all of them say that it is the model", async () => {
        const fitted = await said(TRUTH, await photosOf(TRUTH, { off: 3, hand: true }));
        expect(fitted.photos.every((photo) => photo.moved && photo.moved.after > 0.96)).toBe(true);
        expect(fitted.text).toContain("hides in a fitted camera");
        const high = await said(each((b) => ({ ...b, at: [b.at[0], b.at[1] + 0.05, b.at[2]] })), await photosOf(TRUTH, { hand: true }));
        expect(high.photos.every((photo) => photo.moved === null)).toBe(true);
        expect(high.whole!.by[1]).toBeCloseTo(-0.05, 2);
    });
});
