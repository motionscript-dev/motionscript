import { describe, expect, it } from "vitest";
import { formOfPhotos3D } from "../src/stage3d/form";
import { finerIn, shareIn } from "../src/photo-form/detail";
import { formGlb, meshOfGlb } from "../src/photo-form/glb";
import { matrixOf } from "../src/photo-form/lens";
import { normalsOf, type Mesh } from "../src/photo-form/mesh";
import { areaOf, modelOf } from "../src/photo-form/model";
import { simplified } from "../src/photo-form/simplify";
import { lensAt, offBy, photosOf, reachOfStone, shaped } from "./photo-form.fixtures";

/** Small, or it takes most of a minute. */
const SIZE = { width: 240, height: 300, focal: 540 }, PIXEL = 4 / SIZE.focal;

/** As a photo a person gives, with its camera, and its outline as a mask. */
const given = (turns: readonly number[]) => photosOf(shaped(reachOfStone), turns.map((a) => lensAt((a * Math.PI) / 180, 0.05, SIZE))).map(({ name, lens, rgba, inside: { width, height, data } }) => ({
    name, reference: { width, height, data: rgba as Uint8Array }, mask: { width, height, data: Uint8Array.from({ length: data.length * 4 }, (_, i) => (i % 4 === 3 || data[i >> 2] ? 255 : 0)) },
    camera: { size: { width, height }, camera: { type: "perspective" as const, position: { x: lens.eye[0], y: lens.eye[1], z: lens.eye[2] }, lookAt: { x: 0, y: 0, z: 0 }, fov: (Math.atan(height / 2 / lens.focal) * 360) / Math.PI } },
}));

const isClosed = ({ index }: Mesh) => {
    const sides = new Map<string, number>();
    for (let i = 0; i < index.length; i++) { const a = index[i], b = index[i % 3 === 2 ? i - 2 : i + 1], key = `${Math.min(a, b)} ${Math.max(a, b)}`; sides.set(key, (sides.get(key) ?? 0) + (a < b ? 1 : -1)); }
    return [...sides.values()].every((v) => v === 0);
};

describe("a form light enough to show", () => {
    const fine = shaped(reachOfStone, 0.02);

    it("has few triangles, is closed and lies where the fine one does", () => {
        const light = simplified(fine, 4000);
        expect(fine.index.length / 3).toBeGreaterThan(30_000);
        expect(light.index.length / 3).toBeLessThanOrEqual(4000);
        expect(isClosed(light)).toBe(true);
        expect(offBy(light, reachOfStone, 0, 0.02).most).toBeLessThan(0.15);
        expect(Math.abs(areaOf(light) / areaOf(fine) - 1)).toBeLessThan(0.01);
    });

    it("is finer in the part asked for, and stays one closed surface", () => {
        const part = { min: [-0.25, 0.4, -0.3], max: [0.25, 0.9, 0.9] }, inPart = (at: ArrayLike<number>, index: ArrayLike<number>) => { const share = shareIn(part, at); let n = 0; for (let t = 0; t < index.length; t += 3) if (share[index[t]] === 1) n++; return n; };
        const { mesh } = finerIn(fine, shareIn(part, fine.at));
        expect(isClosed(mesh)).toBe(true);
        expect(inPart(mesh.at, mesh.index) / inPart(fine.at, fine.index)).toBeCloseTo(4, 0);
        expect(areaOf(mesh)).toBeCloseTo(areaOf(fine), 6);
        const plain = modelOf(fine, 4000), light = modelOf(mesh, 4000, part), more = inPart(light.position, light.index);
        expect(light.index.length / 3).toBeLessThanOrEqual(6000);
        expect(more).toBeGreaterThan(3 * inPart(plain.position, plain.index));
        expect(light.index.length / 3 - more).toBeGreaterThan(0.6 * (plain.index.length / 3));
    });

    it("has the fine one's relief in its normal picture, by the picture's own right and up", () => {
        const { position, normal, uv, index, relief: { width, data } } = modelOf(fine, 3000), truth = normalsOf(fine);
        const near = (p: number[]) => { let best = 0, far = Infinity; for (let i = 0; i < fine.at.length; i += 3) { const d = (fine.at[i] - p[0]) ** 2 + (fine.at[i + 1] - p[1]) ** 2 + (fine.at[i + 2] - p[2]) ** 2; if (d < far) { far = d; best = i; } } return truth.subarray(best, best + 3); };
        let plain = 0, mapped = 0, count = 0;
        for (let t = 0; t < index.length; t += 3 * 37) {
            const v = [index[t], index[t + 1], index[t + 2]], P = v.map((i) => [...position.subarray(i * 3, i * 3 + 3)]), T = v.map((i) => [...uv.subarray(i * 2, i * 2 + 2)]), mid = (a: number[][]) => a[0].map((_, c) => (a[0][c] + a[1][c] + a[2][c]) / 3);
            const n = mid(v.map((i) => [...normal.subarray(i * 3, i * 3 + 3)])), p = mid(P), at = mid(T), real = near(p);
            // The way u and v run over the triangle, from its corners.
            const e1 = P[1].map((q, c) => q - P[0][c]), e2 = P[2].map((q, c) => q - P[0][c]), [a, b, c, d] = [T[1][0] - T[0][0], T[2][0] - T[0][0], T[1][1] - T[0][1], T[2][1] - T[0][1]], det = a * d - b * c;
            const unit = (q: number[]) => { const l = Math.hypot(...q); return q.map((x) => x / l); }, along = unit(e1.map((q, k) => (q * d - e2[k] * c) / det)), down = unit(e1.map((q, k) => (e2[k] * a - q * b) / det));
            const texel = (Math.floor(at[1] * width) * width + Math.floor(at[0] * width)) * 4, [x, y, z] = [0, 1, 2].map((k) => data[texel + k] / 127.5 - 1), out = unit(n.map((q, k) => along[k] * x - down[k] * y + q * z)), straight = unit(n);
            plain += Math.acos(Math.min(1, straight.reduce((s, q, k) => s + q * real[k], 0)));
            mapped += Math.acos(Math.min(1, out.reduce((s, q, k) => s + q * real[k], 0)));
            count++;
        }
        expect(count).toBeGreaterThan(50);
        expect(mapped).toBeLessThan(plain * 0.6);
    });

    it("comes back out of its file", () => {
        const model = modelOf(fine, 2000), back = meshOfGlb(formGlb(model, new Uint8Array([1, 2, 3]), "stone"));
        expect(back.index).toEqual(model.index);
        expect(Float32Array.from(back.at)).toEqual(model.position);
    });
});

describe("a form of photos", () => {
    it("measures what two photos show, says how much that is, and gives the cameras it belongs to", async () => {
        const steps: number[] = [], photos = given([0, 18, 36]), { report, glb, cameras, text } = await formOfPhotos3D({ photos, triangles: 20_000, onStep: (_, done) => steps.push(done) });
        expect(offBy(meshOfGlb(glb(new Uint8Array(4))), reachOfStone, 0.31, PIXEL).half).toBeLessThan(1);
        expect(report.measured).toBeGreaterThan(0.25);
        expect(report.measured + report.shaped + report.unseen).toBeCloseTo(1, 2);
        expect(report.next).toMatchObject({ around: expect.any(Number) });
        expect(Math.abs(report.next!.around)).toBeGreaterThan(90);
        expect(steps).toEqual([...steps].sort((a, b) => a - b));
        expect(steps.at(-1)).toBe(1);
        expect(cameras.map((c) => c.photo)).toEqual(["p0", "p1", "p2"]);
        // Handed over as a turn, it looks the way the one given does.
        const { x, y, z, w } = (cameras[1].camera as unknown as { quaternion: { x: number; y: number; z: number; w: number } }).quaternion, forward = [-2 * (x * z + w * y), -2 * (y * z - w * x), 2 * (x * x + y * y) - 1], true_ = matrixOf(lensAt((18 * Math.PI) / 180, 0.05, SIZE));
        forward.forEach((v, c) => expect(Math.abs(v - true_[8 + c])).toBeLessThan(0.02));
        expect(text.join("\n")).toMatch(/measured in two photos or more/);
    }, 240_000);

    it("gives the body and says why where photos stand too far apart", async () => {
        const { report, text } = await formOfPhotos3D({ photos: given([0, 90]), triangles: 5000 });
        expect(report).toMatchObject({ compared: false, measured: 0, depthOpen: false });
        expect(text.join("\n")).toMatch(/too far apart to compare \(p0 to p1: (89|90) degrees\)/);
        expect(report.photos.every((p) => p.overlap > 0.95)).toBe(true);
    }, 120_000);

    it("says that the depth is open where all photos are from one side", async () => {
        const { report, text } = await formOfPhotos3D({ photos: given([0, 16]), body: true, triangles: 5000 });
        expect(report.depthOpen).toBe(true);
        expect(text.join("\n")).toMatch(/How deep it is was not measured/);
    }, 120_000);

    it("says where the thing is when a finer part is asked for beside it", async () => {
        await expect(formOfPhotos3D({ photos: given([0, 20]), body: true, detail: { min: [4, 4, 4], max: [5, 5, 5] } })).rejects.toMatchObject({ code: "INVALID_OPTION", fix: expect.stringMatching(/reaches from -0\.\d+/) });
    }, 60_000);

    it("says what a photo lacks", async () => {
        const [photo, other] = given([0, 20]);
        await expect(formOfPhotos3D({ photos: [{ ...photo, mask: undefined }, other] })).rejects.toMatchObject({ code: "INVALID_MASK" });
        await expect(formOfPhotos3D({ photos: [{ ...photo, camera: undefined }, other] })).rejects.toMatchObject({ code: "INVALID_CAMERA" });
        await expect(formOfPhotos3D({ photos: [photo, other], start: new Uint8Array(30) })).rejects.toMatchObject({ code: "INVALID_OPTION", message: expect.not.stringContaining("one photo") });
        await expect(formOfPhotos3D({ photos: [photo] })).rejects.toMatchObject({ code: "INVALID_OPTION", message: "There is only one photo." });
    });
});
