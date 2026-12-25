import { describe, expect, it } from "vitest";
import { cameraOrbit } from "@/attributes/render3d/orbit";
import { solvePhotos3D } from "@/photo3d/photos";
import { PhotoSolveError, type PhotoInput3D, type PhotoPoint3D, type PhotoSolution3D } from "@/photo3d/types";
import { awayFrom, cloud, creature, guess, HEIGHT, marked, median, random, shapeError, view, WIDTH, type Random, type Spot } from "./trials";

const TRIALS = 60;
const anyView = ({ next, normal }: Random, azimuth = next() * 360) => view({ azimuth, elevation: 8 + next() * 25, fov: 20 + next() * 30, roll: normal() * 2, middle: [0, 0.4, 0] });
const around = (r: Random, count: number) => {
    const first = r.next() * 360;
    return Object.fromEntries(Array.from({ length: count }, (_, i) => [`photo ${i + 1}`, anyView(r, first + (i * 360) / count + (r.next() - 0.5) * 30)]));
};
const code = (input: PhotoInput3D) => {
    try {
        solvePhotos3D(input);
    } catch (error) {
        return [(error as PhotoSolveError).code, (error as Error).message].join(" ");
    }
    return "";
};
const warned = ({ warnings }: PhotoSolution3D) => warnings.join("\n");

/** Each row's numbers over many made-up things are in the plan's results; these hold the bounds that matter. */
describe("solvePhotos3D", { timeout: 120_000 }, () => {
    it("finds the camera from exact places, and says how sure it is", () => {
        const off: number[] = [];
        let held = 0;
        for (let i = 0; i < TRIALS; i++) {
            const r = random(100 + i), thing = creature(r), photo = anyView(r);
            const { input } = marked(r, thing, { photo }, { px: 2, guesses: thing.spots, within: 0 });
            const { cameras: [camera], points } = solvePhotos3D(input);
            off.push(awayFrom(photo, camera));
            if (off[i] <= camera.within.direction!) held++;
            expect(points.every((point) => Math.hypot(...point.moved!) < 1e-9)).toBe(true);
        }
        expect(median(off)).toBeLessThan(1);
        expect(held / TRIALS).toBeGreaterThan(0.88);
    });

    it("moves places guessed 6% off to where the photo has them, and holds what it says", () => {
        const off: number[] = [];
        let held = 0, falseAlarms = 0, sized = 0, sizes = 0;
        for (let i = 0; i < TRIALS; i++) {
            const r = random(300 + i), thing = creature(r), photo = anyView(r);
            const answer = solvePhotos3D(marked(r, thing, { photo }, { px: 2, guesses: guess(r, thing.spots, 0.06) }).input);
            off.push(awayFrom(photo, answer.cameras[0]));
            if (off[i] <= answer.cameras[0].within.direction!) held++;
            if (answer.swapped.length + answer.points.flatMap((point) => point.marks).filter((mark) => mark.wrong).length > 0) falseAlarms++;
            for (const { between: [a, b], distance, within } of answer.sizes) {
                sizes++;
                if (Math.abs(distance - Math.hypot(...thing.spots[a].map((v, k) => v - thing.spots[b][k]))) <= within!) sized++;
            }
        }
        expect(median(off)).toBeLessThan(3);
        expect(held / TRIALS).toBeGreaterThan(0.85);
        expect(sized / sizes).toBeGreaterThan(0.85);
        expect(falseAlarms).toBeLessThanOrEqual(2);
    });

    it("says so when guesses alone cannot tell", () => {
        let honest = 0;
        for (let i = 0; i < 30; i++) {
            const r = random(500 + i), thing = cloud(r), photo = anyView(r);
            const { cameras: [camera], unsure, warnings, improve } = solvePhotos3D(marked(r, thing, { photo }, { px: 2, guesses: guess(r, thing.spots, 0.08) }).input);
            if (unsure || awayFrom(photo, camera) <= 3) honest++;
            if (unsure) {
                expect(warnings.join()).toMatch(/do not tell where|different answer/);
                expect(improve[0]).toMatch(/Another photo/);
            }
        }
        expect(honest).toBeGreaterThanOrEqual(28);
    });

    it("finds the proportions of a thing in four photos of which nothing is guessed", () => {
        const shapes: number[] = [];
        for (let i = 0; i < 25; i++) {
            const r = random(700 + i), thing = cloud(r);
            const answer = solvePhotos3D(marked(r, thing, around(r, 4), { px: 2 }).input);
            shapes.push(shapeError(thing, answer));
            expect(answer.settled).toEqual({ size: false, turn: false, place: false });
            expect(warned(answer)).toMatch(/Nothing says how large/);
        }
        expect(median(shapes)).toBeLessThan(0.02);
    });

    it("takes its size from one distance, its middle and front from the pairs and the ground", () => {
        const r = random(11), thing = creature(r);
        const { input } = marked(r, thing, around(r, 3), { px: 1 });
        const reach = Math.hypot(...thing.spots.crown.map((v, i) => v - thing.spots["foot left"][i]));
        const answer = solvePhotos3D({ ...input, relations: [...thing.relations, { distance: reach * 10, between: ["crown", "foot left"] }] });
        expect(answer.settled.size).toBe(true);
        for (const { name, at } of answer.points) {
            // Front to back nothing says where 0 is.
            const [x, y] = thing.spots[name];
            expect(at.x / 10).toBeCloseTo(x, 1);
            expect(at.y / 10).toBeCloseTo(y, 1);
        }
    });

    it("solves a turntable as one camera that stood still", () => {
        const r = random(21), thing = cloud(r);
        const views = Object.fromEntries([0, 80, 170, 260].map((azimuth) => [`at ${azimuth}`, view({ azimuth, elevation: 20, fov: 35 })]));
        const answer = solvePhotos3D({ ...marked(r, thing, views, { px: 1 }).input, turntable: true });
        const [first, ...rest] = answer.cameras;
        for (const camera of rest) {
            expect(camera.fov).toBeCloseTo(first.fov, 6);
            expect(camera.stage.elevation).toBeCloseTo(first.stage.elevation, 1);
        }
        expect(shapeError(thing, answer)).toBeLessThan(0.02);
    });

    it("exchanges two marks back, and names them", () => {
        let named = 0;
        for (let i = 0; i < 20; i++) {
            const r = random(900 + i), thing = creature(r), photo = anyView(r);
            const { input, points } = marked(r, thing, { photo }, { px: 1, guesses: guess(r, thing.spots, 0.03) });
            const [a, b] = ["crown", "foot left"].map((name) => points.find((point) => point.name === name)!);
            const exchanged = points.map((point): PhotoPoint3D => (point === a ? { ...a, pixels: b.pixels } : point === b ? { ...b, pixels: a.pixels } : point));
            const answer = solvePhotos3D({ ...input, points: exchanged });
            if ([...(answer.swapped[0]?.names ?? [])].sort().join() !== "crown,foot left") continue;
            named++;
            expect(awayFrom(photo, answer.cameras[0])).toBeLessThan(8);
            expect(warned(answer)).toMatch(/"(crown|foot left)" and "(crown|foot left)" look exchanged/);
        }
        expect(named).toBeGreaterThanOrEqual(18);
    });

    it("tries a photo whose lefts and rights are all exchanged the other way round, and says so", () => {
        let said = 0;
        for (let i = 0; i < 20; i++) {
            const r = random(1100 + i), thing = creature(r), photo = view({ azimuth: 25 + r.next() * 40, elevation: 15 + r.next() * 15, fov: 40, middle: [0, 0.4, 0] });
            const { input, points } = marked(r, thing, { photo }, { px: 1, guesses: guess(r, thing.spots, 0.03) });
            const twin = (name: string) => (name.endsWith("left") ? name.replace("left", "right") : name.replace("right", "left"));
            const answer = solvePhotos3D({ ...input, points: points.map((point) => ({ ...point, pixels: points.find((p) => p.name === twin(point.name))!.pixels })) });
            if (answer.mirrored !== "photo") continue;
            said++;
            expect(warned(answer)).toMatch(/Left and right look exchanged/);
            expect(awayFrom(photo, answer.cameras[0])).toBeLessThan(8);
        }
        expect(said).toBeGreaterThanOrEqual(18);
    });

    it("names the one photo of four that is the other way round, and not the three it turns over", () => {
        for (let i = 0; i < 8; i++) {
            const r = random(1300 + i), thing = creature(r), views = around(r, 4);
            const { input, points } = marked(r, thing, views, { px: 1 });
            const twin = (name: string) => (name.endsWith("left") ? name.replace("left", "right") : name.replace("right", "left"));
            const turned = points.map((point) => ({ ...point, pixels: { ...point.pixels, "photo 2": points.find((p) => p.name === twin(point.name))!.pixels["photo 2"] } }));
            const answer = solvePhotos3D({ ...input, points: turned });
            expect(answer.mirrored).toBe("photo 2");
            expect(Math.max(...answer.cameras.map((camera) => awayFrom(views[camera.photo], camera)))).toBeLessThan(8);
        }
    });

    it("leaves out one bad mark in four photos, and one that nothing checks is said to be so", () => {
        const r = random(31), thing = cloud(r);
        const { input, points } = marked(r, thing, around(r, 4), { px: 1 });
        const spoiled = points.map((point, i): PhotoPoint3D => {
            if (i !== 3) return point;
            const [x, y] = point.pixels["photo 2"];
            return { ...point, pixels: { ...point.pixels, "photo 2": [x + 45, y - 60] } };
        });
        const answer = solvePhotos3D({ ...input, points: spoiled });
        const wrong = answer.points.flatMap((point) => point.marks.filter((mark) => mark.wrong).map((mark) => `${point.name} in ${mark.photo}`));
        expect(wrong).toEqual(["p3 in photo 2"]);
        expect(shapeError(thing, answer)).toBeLessThan(0.02);
        const once = solvePhotos3D({ ...input, points: [...points, { name: "tag", pixels: { "photo 1": [600, 450] } }] });
        expect(once.points.find((point) => point.name === "tag")!.marks[0].unchecked).toBe(true);
    });

    it("uses upright edges, a level rim and the whole picture of a crop", () => {
        const r = random(41), photo = view({ azimuth: 40, elevation: 22, fov: 34, roll: 3, middle: [0, 0.4, 0] }), thing = creature(r);
        const guesses = guess(r, thing.spots, 0.08);
        const { input } = marked(r, thing, { photo }, { px: 1, guesses });
        const edge = (x: number, z: number) => ({ from: photo.see([x, 0, z]), to: photo.see([x, 0.9, z]), along: "y" });
        const loose = solvePhotos3D(input).cameras[0], held = solvePhotos3D({ ...input, photos: [{ ...input.photos[0], lines: [edge(-0.6, -0.5), edge(0.6, -0.5)] }] }).cameras[0];
        expect(held.within.roll!).toBeLessThan(loose.within.roll!);
        expect(Math.abs(held.roll - 3)).toBeLessThan(0.7);

        const rim = Array.from({ length: 9 }, (_, i): [number, number] => photo.see([0.3 * Math.cos(i * 0.7), 0.5, 0.3 * Math.sin(i * 0.7)]));
        const round = solvePhotos3D({ ...input, photos: [{ ...input.photos[0], circles: [{ pixels: rim, center: "rim" }] }], points: [...input.points, { name: "rim", pixels: {}, at: [0, 0.5, 0] }] });
        expect(Math.abs(round.circles[0].radius - 0.3)).toBeLessThan(round.circles[0].within!);

        const cut = { x: 260, y: 90, width: 700, height: 760 };
        const points = input.points.map((point) => ({ ...point, at: thing.spots[point.name], within: 0, pixels: { photo: [point.pixels.photo[0] - cut.x, point.pixels.photo[1] - cut.y] as [number, number] } }));
        const cropped = solvePhotos3D({ photos: [{ name: "photo", width: cut.width, height: cut.height, crop: { width: WIDTH, height: HEIGHT, x: cut.x, y: cut.y } }], points });
        expect(cropped.cameras[0].frame).toEqual({ width: WIDTH, height: HEIGHT, x: cut.x, y: cut.y });
        expect(awayFrom(photo, cropped.cameras[0])).toBeLessThan(1.5);
        const unknown = solvePhotos3D({ photos: [{ name: "photo", width: cut.width, height: cut.height, crop: true }], points }).cameras[0];
        expect(awayFrom(photo, unknown)).toBeLessThan(unknown.within.direction!);
    });

    it("gives the camera as a stage's props, level when asked", () => {
        const r = random(51), thing = creature(r), photo = view({ azimuth: cameraOrbit(62), elevation: 21, fov: 36, middle: [0, 0.4, 0] });
        const { input } = marked(r, thing, { photo }, { px: 0, guesses: thing.spots, within: 0 });
        const { cameras: [{ stage, roll }] } = solvePhotos3D({ ...input, level: true });
        expect(roll).toBeCloseTo(0, 3);
        expect(stage.orbit).toBeCloseTo(62, 0);
        expect(stage.elevation).toBeCloseTo(21, 0);
        expect(stage.fov).toBeGreaterThan(33);
        expect(stage.fov).toBeLessThan(39);
    });

    it("warns of a lens that collapses and a camera under the floor", () => {
        // A flat view, told to be so by exact places: no photo has this lens.
        const r = random(61), thing = creature(r);
        const long = marked(r, thing, { photo: view({ azimuth: 30, elevation: 15, fov: 5, middle: [0, 0.4, 0] }) }, { px: 0, guesses: thing.spots, within: 0 });
        expect(warned(solvePhotos3D(long.input))).toMatch(/came out very long/);
        const below = marked(r, thing, { photo: view({ azimuth: 30, elevation: -30, fov: 40, middle: [0, 0.4, 0] }) }, { px: 0, guesses: thing.spots, within: 0 });
        expect(warned(solvePhotos3D(below.input))).toMatch(/under the floor/);
    });

    it("says of a real cat with places guessed by eye how far off its camera may be", () => {
        const guessed: [string, [number, number], Spot][] = [
            ["near ear", [385, 210], [-0.045, 0.21, 0.02]], ["far ear", [568, 185], [0.045, 0.21, 0.02]], ["near eye", [537, 430], [-0.027, 0.145, 0.066]], ["far eye", [646, 407], [0.027, 0.145, 0.066]],
            ["nose", [631, 485], [0, 0.126, 0.082]], ["near paw", [500, 918], [-0.029, 0.012, 0.055]], ["far paw", [622, 868], [0.029, 0.012, 0.055]], ["rump", [240, 860], [-0.045, 0.012, -0.05]],
        ];
        const { cameras: [{ stage, within }], unsure } = solvePhotos3D({
            photos: [{ name: "cat", width: 815, height: 1116 }],
            points: guessed.map(([name, pixel, at]) => ({ name, pixels: { cat: pixel }, at })),
            relations: [{ mirrored: ["near ear", "far ear"] }, { mirrored: ["near eye", "far eye"] }, { mirrored: ["near paw", "far paw"] }, { middle: ["nose"] }],
        });
        // Taken from orbit 141.6, elevation 18.9. Eight spots guessed by eye do not settle it, and that is what is said.
        const toward = (orbit: number, elevation: number) => { const [o, e] = [(orbit * Math.PI) / 180, (elevation * Math.PI) / 180]; return [Math.cos(e) * Math.cos(o), Math.sin(e), Math.cos(e) * Math.sin(o)]; };
        const [a, b] = [toward(stage.orbit, stage.elevation), toward(141.6, 18.9)];
        expect((Math.acos(a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) * 180) / Math.PI).toBeLessThan(within.direction!);
        expect(unsure).toBe(true);
    });

    it("refuses what cannot be right, by name", () => {
        const points = ([[-0.5, 0, 0], [0.5, 0, 0], [0, 1, 0], [0, 0.5, 0.5]] as Spot[]).map((at, i): PhotoPoint3D => ({ name: `p${i}`, at, pixels: { a: [100 + i * 50, 100 + (i % 3) * 60] } }));
        const photos = [{ name: "a", width: 400, height: 300 }];
        expect(code({ photos, points: [...points, { name: "ear", pixels: { a: [4000, 100] } }] })).toMatch(/INVALID_POINT "ear" is marked at 4000, 100, outside photo "a", which is 400 x 300/);
        expect(code({ photos, points: points.slice(0, 3) })).toMatch(/TOO_FEW_POINTS/);
        expect(code({ photos, points: points.map(({ name, pixels }) => ({ name, pixels })) })).toMatch(/TOO_FEW_POINTS One photo says nothing of depth/);
        expect(code({ photos, points, relations: [{ mirrored: ["p0", "tail"] }] })).toMatch(/INVALID_RELATION .*"tail"/);
        expect(code({ photos, points, relations: [{ beside: ["p0", "p1"] } as never] })).toMatch(/INVALID_RELATION .*is no relation/);
        expect(code({ photos, points: [0, 1, 2, 3, 4].map((x) => ({ name: `q${x}`, at: [x, x, 0], pixels: { a: [x * 10, x * 10] } })) })).toMatch(/POINTS_ON_A_LINE/);
        expect(code({ photos: [...photos, { name: "b", width: 400, height: 300 }], points })).toMatch(/TOO_FEW_POINTS Photo "b" shows 0/);
    });
});
