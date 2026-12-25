import { describe, expect, it } from "vitest";
import { cameraOrbit } from "@/attributes/render3d/orbit";
import { solvePhotos3D } from "@/photo3d/photos";
import { PhotoSolveError, type PhotoInput3D, type PhotoPoint3D, type PhotoRelation3D, type PhotoSolution3D } from "@/photo3d/types";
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

    it("blames the one mark that is far off, and neither a right one nor a word", () => {
        for (const [i, name] of ["foot left", "foot right", "heel left", "top left"].entries()) {
            const r = random(4000 + i), thing = creature(r);
            const { input, points } = marked(r, thing, Object.fromEntries([0, 30, 45].map((azimuth, k) => ["abc"[k], view({ azimuth, elevation: 5, fov: 25, roll: 0, middle: [0, 0.4, 0] })])), { px: 2 });
            const far = points.map((point) => (point.name !== name ? point : { ...point, pixels: { ...point.pixels, b: [point.pixels.b[0] - 350, point.pixels.b[1] - 300] as const } }));
            const answer = solvePhotos3D({ ...input, points: far });
            expect(answer.points.flatMap((point) => point.marks.filter((mark) => mark.wrong).map((mark) => `${point.name} in ${mark.photo}`))).toEqual([`${name} in b`]);
            expect([answer.leftOut, answer.flipped]).toEqual([[], []]);
        }
    });

    it("exchanges two marks of one photo back where the other three agree", () => {
        for (const [i, [a, b]] of ([["heel left", "side right"], ["foot left", "heel right"], ["nose", "side left"]] as const).entries()) {
            const r = random(4200 + i), { input, points } = marked(r, creature(r), around(r, 4), { px: 2 });
            const at = (name: string) => points.find((point) => point.name === name)!.pixels["photo 1"];
            const wrong = points.map((point) => (point.name !== a && point.name !== b ? point : { ...point, pixels: { ...point.pixels, "photo 1": at(point.name === a ? b : a) } }));
            const answer = solvePhotos3D({ ...input, points: wrong });
            expect(answer.swapped.map(({ photo, names }) => [photo, ...[...names].sort()])).toEqual([["photo 1", a, b]]);
            expect(answer.points.some((point) => point.marks.some((mark) => mark.wrong)) || answer.leftOut.length > 0).toBe(false);
        }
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

    it("says that spots on an uneven ground tilt the cameras, and how far they are from level", () => {
        const solveOn = (rise: number, rolls: readonly number[] = [0, 0, 0, 0]) => {
            const r = random(77), spots = { ...cloud(r, 12).spots, a: [-0.2, -0.6, 0.15], b: [0.2, -0.6 + rise, 0.1], c: [0, -0.6, -0.2] } as Record<string, Spot>;
            const views = Object.fromEntries([0, 30, 60, 90].map((azimuth, i) => [`v${i}`, view({ azimuth, elevation: 3, fov: 25, roll: rolls[i] })]));
            const { input } = marked(r, { spots, relations: [{ ground: ["a", "b", "c"] }] }, views, { px: 0.7 });
            return solvePhotos3D(input).warnings.filter((text) => text.includes("tilt the cameras"));
        };
        expect(solveOn(0)).toEqual([]);
        expect(solveOn(0, [4, -3, 5, -4])).toEqual([]);
        expect(solveOn(0.03)).toEqual([expect.stringMatching(/^The 3 spots said to be on the ground tilt the cameras by up to [345]\.\d°\. .* up to 0\.0[23]\d* apart in height, over 0\.\d+\. .* leave only "a" under `ground` and solve `level`/)]);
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

    /** A turned thing, the marks a pixel or two off, as one that is marked by eye is. */
    const turned = (seed: number, thing = creature(random(seed)), angles = [0, 30, 45, 60]) => {
        const views = Object.fromEntries(angles.map((azimuth, i) => ["abcdef"[i], view({ azimuth, elevation: 9, fov: 25, middle: [0, 0.4, 0] })]));
        return { thing, views, ...marked(random(seed + 1), thing, views, { px: 1.5 }) };
    };
    const worst = (views: ReturnType<typeof turned>["views"], { cameras }: PhotoSolution3D) => Math.max(...cameras.map((camera) => awayFrom(views[camera.photo], camera)));

    it("takes a known lens from any of the photos that share it", () => {
        const { input } = turned(71);
        for (const known of ["a", "b", "d"]) {
            const answer = solvePhotos3D({ ...input, turntable: true, photos: input.photos.map((photo) => (photo.name === known ? { ...photo, fov: 25 } : photo)) });
            for (const { fov } of answer.cameras) expect(fov).toBeCloseTo(25, 3);
        }
        expect(code({ ...input, sameLens: true, photos: input.photos.map((photo, i) => ({ ...photo, fov: 25 + i })) })).toMatch(/INVALID_PHOTO/);
    });

    it("solves crops of a turntable, said to be crops or not", () => {
        const { input, points, views } = turned(73), cut = { x: 210, y: 60, width: 640, height: 800 };
        const over = points.map((point): PhotoPoint3D => ({ ...point, pixels: { ...point.pixels, c: [point.pixels.c[0] - cut.x, point.pixels.c[1] - cut.y] } }));
        const solved = (crop: PhotoInput3D["photos"][number]["crop"]) => solvePhotos3D({ ...input, points: over, turntable: true, photos: input.photos.map((photo) => (photo.name === "c" ? { ...photo, width: cut.width, height: cut.height, crop } : photo)) });
        expect(worst(views, solved({ width: WIDTH, height: HEIGHT, x: cut.x, y: cut.y }))).toBeLessThan(2);
        for (const answer of [solved(true), solved(undefined)]) expect(worst(views, answer) < 5 || answer.unsure).toBe(true);
        expect(warned(solved(undefined))).toMatch(/"c" .*another shape/);
    });

    it("names a false word instead of the marks that are right", () => {
        const { input, thing, points, views } = turned(75), relations = thing.relations;
        const lies: PhotoRelation3D[] = [{ ground: ["top left"] }, { level: ["foot left", "crown"] }, { above: ["foot left", "crown"] }, { mirrored: ["nose", "crown"] }];
        for (const lie of lies) {
            const answer = solvePhotos3D({ ...input, points, relations: [...relations, lie] });
            expect(answer.leftOut.length, JSON.stringify(lie)).toBeGreaterThan(0);
            expect([answer.leftOut[0].said, ...answer.leftOut[0].or]).toContainEqual(lie);
            expect(answer.points.flatMap((point) => point.marks).filter((mark) => mark.wrong)).toEqual([]);
            expect(worst(views, answer)).toBeLessThan(5);
        }
        expect(solvePhotos3D(input).leftOut).toEqual([]);
    });

    it("never blames the one distance that says how large it all is", () => {
        const { input, thing, points } = turned(75), { spots } = thing;
        const apart = (a: string, b: string): PhotoRelation3D => ({ distance: Math.hypot(...spots[a].map((v, k) => v - spots[b][k])), between: [a, b] });
        const lie: PhotoRelation3D = { level: ["crown", "nose"] }, size = apart("crown", "foot left"), relations = [...thing.relations, size, lie];
        // A height of one place alone is no size either.
        for (const zero of [undefined, [null, 0, null] as const]) {
            const answer = solvePhotos3D({ ...input, points: points.map((point) => (point.name === "foot left" ? { ...point, at: zero } : point)), relations });
            expect(answer.leftOut.map(({ said }) => said)).toEqual([lie]);
            expect(answer.leftOut[0].or).not.toContainEqual(size);
        }
        const wrong = { ...apart("nose", "heel right"), distance: 2 } as PhotoRelation3D;
        const { leftOut: [{ said }] } = solvePhotos3D({ ...input, points, relations: [...thing.relations, size, apart("side left", "top right"), wrong] });
        expect(said).toEqual(wrong);
    });

    it("names a false `nearer`", () => {
        const { input, thing, points, views } = turned(75), { spots } = thing;
        const toward = (name: string) => [8, 9, 10].reduce((sum, i) => sum + views.a.matrix[i] * spots[name][i - 8], 0);
        const [near, far] = ["nose", "heel left"].sort((a, b) => toward(b) - toward(a));
        const said = (nearer: [string, string]) => solvePhotos3D({ ...input, points, relations: [...thing.relations, { nearer, photo: "a" }] }).leftOut.map((one) => one.said);
        expect(said([near, far])).toEqual([]);
        expect(said([far, near])).toEqual([{ nearer: [far, near], photo: "a" }]);
    });

    it("says that it was no turntable", () => {
        const { input, views } = (() => {
            const thing = creature(random(77)), views = Object.fromEntries([[0, 5], [40, 15], [80, 35], [120, 8]].map(([azimuth, elevation], i) => ["abcd"[i], view({ azimuth, elevation, fov: 30, middle: [0, 0.4, 0] })]));
            return { views, ...marked(random(78), thing, views, { px: 1.5 }) };
        })();
        const answer = solvePhotos3D({ ...input, turntable: true });
        expect(answer.leftOut[0]?.said).toBe("turntable");
        expect(worst(views, answer)).toBeLessThan(5);
    });

    it("blames a false middle before the one true pair that speaks against it, and names both", () => {
        let first = 0, found = 0;
        for (let i = 0; i < 8; i++) {
            const r = random(8100 + i), thing = creature(r), turn = r.next() * 360;
            thing.spots.tag = [0.12 + r.next() * 0.2, thing.spots.crown[1] * 0.5, (r.next() - 0.5) * 0.5];
            const pair: PhotoRelation3D = { mirrored: ["foot left", "foot right"] }, lie: PhotoRelation3D = { middle: ["tag"] };
            const photos = Object.fromEntries([0, 90, 180, 270].map((by) => [`from ${by}`, anyView(r, turn + by)]));
            const { input } = marked(r, thing, photos, { px: 2 });
            const { leftOut, warnings } = solvePhotos3D({ ...input, relations: [pair, { ground: ["foot left", "foot right", "heel left", "heel right"] }, lie] });
            if (leftOut.length === 0) continue;
            found++;
            if ("middle" in (leftOut[0].said as object)) first++;
            expect([leftOut[0].said, ...leftOut[0].or]).toEqual(expect.arrayContaining([pair, lie]));
            expect(warnings.join("\n")).toMatch(/One of these is false: that "tag" is in the middle; that "foot left" and "foot right" mirror each other/);
        }
        expect(found).toBeGreaterThan(4);
        expect(first).toBe(found);
    });

    it("flips a photo back that was flipped as a picture, and names it", () => {
        const { input, points, views } = turned(81, cloud(random(81), 12));
        for (const name of ["a", "c"]) {
            const over = points.map((point): PhotoPoint3D => ({ ...point, pixels: { ...point.pixels, [name]: [WIDTH - point.pixels[name][0], point.pixels[name][1]] } }));
            const answer = solvePhotos3D({ ...input, points: over, turntable: true });
            expect(answer.flipped).toEqual([name]);
            // Marks and errors are told in the picture as it was given.
            expect(answer.cameras.every((camera) => camera.error.mean < 5)).toBe(true);
            expect(shapeError({ spots: Object.fromEntries(points.map(({ name: spot }, i) => [spot, Object.values(cloud(random(81), 12).spots)[i]])), relations: [] }, answer)).toBeLessThan(0.05);
        }
        expect(worst(views, solvePhotos3D({ ...input, turntable: true }))).toBeLessThan(180);
        expect(solvePhotos3D({ ...input, turntable: true }).flipped).toEqual([]);
    });

    it("is unsure of a camera under the floor, and offers the other way round", () => {
        let under = 0, offered = 0, right = 0, settled = 0;
        for (let i = 0; i < 40; i++) {
            const r = random(1500 + i), thing = creature(r), photo = view({ azimuth: r.next() * 360, elevation: 12 + r.next() * 15, fov: 25 + r.next() * 20, middle: [0, 0.4, 0] });
            const { input, points } = marked(r, thing, { photo }, { px: 2, guesses: guess(r, thing.spots, 0.06) });
            const twin = (name: string) => (name.endsWith("left") ? name.replace("left", "right") : name.replace("right", "left"));
            const exchanged = { ...input, points: points.map((point) => ({ ...point, pixels: points.find((p) => p.name === twin(point.name))?.pixels ?? point.pixels })) };
            const answer = solvePhotos3D(exchanged);
            if (answer.cameras[0].stage.elevation > -2) continue;
            under++;
            expect(answer.unsure).toBe(true);
            if (!answer.alternative?.exchanged) continue;
            offered++;
            const [there] = answer.alternative.cameras;
            if (Math.abs(there.elevation - photo.elevation) < 12) right++;
            // What the photo shows of one pair settles it: the names as they were given, so the other of the two.
            const far = (name: string) => Math.hypot(...thing.spots[twin(name)].map((v, k) => v - photo.matrix[12 + k]));
            const pairs = [["foot left", "foot right"], ["foot left", "heel left"]].map((pair) => pair.sort((a, b) => far(a) - far(b)) as [string, string]);
            const [nearer] = pairs.sort(([a, b], [c, d]) => far(d) - far(c) - far(b) + far(a));
            if (solvePhotos3D({ ...exchanged, relations: [...thing.relations, { nearer }] }).cameras[0].stage.elevation > 0) settled++;
        }
        expect(under).toBeGreaterThan(2);
        expect(offered).toBeGreaterThanOrEqual(under - 1);
        expect(right).toBeGreaterThanOrEqual(offered - 1);
        expect(settled).toBeGreaterThanOrEqual(offered - 1);
    });

    it("takes which of two is nearer", () => {
        const r = random(1601), thing = creature(r), photo = view({ azimuth: 35, elevation: 20, fov: 30, middle: [0, 0.4, 0] }), { input } = marked(r, thing, { photo }, { px: 1.5 });
        const nearer: PhotoRelation3D = { nearer: ["foot right", "foot left"] };
        const answer = solvePhotos3D({ ...input, relations: [...thing.relations, nearer] });
        expect(answer.leftOut).toEqual([]);
        expect(awayFrom(photo, answer.cameras[0])).toBeLessThan(answer.cameras[0].within.direction!);
        expect(code({ ...input, relations: [{ nearer: ["foot right", "tail"] }] })).toMatch(/INVALID_RELATION .*"tail"/);
    });

    it("advises two photos to become three, or to say how they were taken", () => {
        const { input } = turned(91, cloud(random(91)), [0, 25]);
        const { improve } = solvePhotos3D(input);
        expect(improve[0]).toMatch(/third photo/);
        expect(improve.join("\n")).toMatch(/turntable/);
    });

    it("refuses what cannot be right, by name", () => {
        const points = ([[-0.5, 0, 0], [0.5, 0, 0], [0, 1, 0], [0, 0.5, 0.5]] as Spot[]).map((at, i): PhotoPoint3D => ({ name: `p${i}`, at, pixels: { a: [100 + i * 50, 100 + (i % 3) * 60] } }));
        const photos = [{ name: "a", width: 400, height: 300 }];
        expect(code({ photos, points: [...points, { name: "ear", pixels: { a: [4000, 100] } }] })).toMatch(/INVALID_POINT "ear" is marked at 4000, 100, outside photo "a", which is 400 x 300/);
        expect(code({ photos: Array.from({ length: 7 }, (_, i) => ({ ...photos[0], name: `${i}` })), points })).toMatch(/INVALID_PHOTO There are 7 photos, and 6 are the most/);
        expect(code({ photos, points: points.slice(0, 3) })).toMatch(/TOO_FEW_POINTS/);
        expect(code({ photos, points: points.map(({ name, pixels }) => ({ name, pixels })) })).toMatch(/TOO_FEW_POINTS One photo says nothing of depth/);
        expect(code({ photos, points, relations: [{ mirrored: ["p0", "tail"] }] })).toMatch(/INVALID_RELATION .*"tail"/);
        expect(code({ photos, points, relations: [{ beside: ["p0", "p1"] } as never] })).toMatch(/INVALID_RELATION .*is no relation/);
        expect(code({ photos, points: [0, 1, 2, 3, 4].map((x) => ({ name: `q${x}`, at: [x, x, 0], pixels: { a: [x * 10, x * 10] } })) })).toMatch(/POINTS_ON_A_LINE/);
        expect(code({ photos: [...photos, { name: "b", width: 400, height: 300 }], points })).toMatch(/TOO_FEW_POINTS No point is marked in photo "b"/);
    });
});

/** Three photos of a creature whose crown is held, and something to read off one of them. */
describe("places read off one photo", { timeout: 120_000 }, () => {
    const setup = (seed: number, px = 2) => {
        const r = random(seed), thing = creature(r), first = r.next() * 360;
        const photos = Object.fromEntries([0, 50, 100].map((turn, i) => [`photo ${i + 1}`, anyView(r, first + turn)]));
        const { input } = marked(r, thing, photos, { px });
        const points = input.points.map((point) => (point.name === "crown" ? { ...point, at: [null, null, thing.spots.crown[2]] as const, within: 0 } : point));
        const relations: PhotoRelation3D[] = [...thing.relations, { distance: distance(thing.spots.crown, thing.spots["foot left"]), between: ["crown", "foot left"] }];
        const mark = (photo: string, spot: Spot): [number, number] => { const [x, y] = photos[photo].see(spot); return [x + r.normal() * px, y + r.normal() * px]; };
        return { r, thing, photos, mark, input: { ...input, points, relations } as PhotoInput3D };
    };
    const distance = (a: Spot, b: Spot) => Math.hypot(...a.map((v, i) => v - b[i]));
    /** Where the photo looks from, level. */
    const across = ({ azimuth }: { azimuth: number }): Spot => [Math.cos((azimuth * Math.PI) / 180), 0, -Math.sin((azimuth * Math.PI) / 180)];
    const plus = (a: Spot, b: Spot, by: number) => a.map((v, i) => v + b[i] * by) as Spot;

    it("finds a pixel on whatever it is said to lie on, and holds what it says", () => {
        const off: Record<string, number[]> = {}, held: Record<string, number> = {};
        const note = (what: string, by: number, within: number | null) => { (off[what] ??= []).push(by); held[what] = (held[what] ?? 0) + Number(by <= within!); };
        for (let i = 0; i < 30; i++) {
            const { r, thing: { spots }, photos, mark, input } = setup(9000 + i), photo = "photo 2", side = across(photos[photo]), some = () => (r.next() - 0.5) * 0.4;
            const [a, b, c] = [spots["side left"], spots.crown, spots.nose], turn = (photos[photo].azimuth * Math.PI) / 180, near = plus(plus(b, [Math.sin(turn), 0, Math.cos(turn)], 0.24), side, 0.18);
            const truth: Record<string, Spot> = {
                ground: [some(), 0, some()], middle: [0, 0.3, some()], height: [some(), b[1] * 0.6, some()], level: [some(), 0.3, c[2]],
                plane: a.map((v, axis) => v + 0.3 * (b[axis] - v) + 0.3 * (c[axis] - v)) as Spot, "one side": plus(a, side, 0.1), "other side": plus(a, side, -0.05), reach: near,
            };
            const on = {
                ground: "ground", middle: "middle", height: { y: b[1] * 0.6 }, level: { z: "nose" }, plane: { plane: ["side left", "crown", "nose"] },
                "one side": { beside: "side left" }, "other side": { beside: "side left" }, reach: { distance: 0.3, from: "crown" },
            } as const;
            const answer = solvePhotos3D({ ...input, measure: [["one side", "other side"], ["ground", "crown"]], places: Object.entries(on).map(([name, lies]) => ({ name, photo, pixel: mark(photo, truth[name]), on: lies })) });
            for (const { name, at, within, slant } of answer.places) if (slant! > 12) note(name, distance([at.x, at.y, at.z], truth[name]), within);
            const [wide, high] = answer.sizes;
            note("width", Math.abs(wide.distance - 0.15), wide.within);
            note("from the ground", Math.abs(high.distance - distance(truth.ground, spots.crown)), high.within);
        }
        expect(Object.keys(off).length).toBe(10);
        for (const [what, list] of Object.entries(off)) {
            expect(held[what] / list.length, what).toBeGreaterThan(0.8);
            expect(median(list), what).toBeLessThan(0.03);
        }
    });

    it("says where every photo has a place, and a point it is not marked in", () => {
        const { thing, photos, input } = setup(9100), spot: Spot = [0.1, 0.2, 0.1];
        const points = input.points.map((point) => (point.name === "nose" ? { ...point, pixels: { "photo 1": point.pixels["photo 1"], "photo 2": point.pixels["photo 2"] } } : point));
        const answer = solvePhotos3D({ ...input, points, places: [{ name: "inside", at: spot }] });
        const [{ seen }] = answer.places, { elsewhere } = answer.points.find(({ name }) => name === "nose")!;
        for (const { photo, pixel, within } of seen) expect(Math.hypot(...photos[photo].see(spot).map((v, i) => v - pixel[i]))).toBeLessThan(within!);
        expect(elsewhere.map(({ photo }) => photo)).toEqual(["photo 3"]);
        expect(Math.hypot(...photos["photo 3"].see(thing.spots.nose).map((v, i) => v - elsewhere[0].pixel[i]))).toBeLessThan(10);
    });

    it("says of a line of sight along what it should meet how little it holds, and of one that misses that it does", () => {
        const { photos, mark, input } = setup(9200), photo = "photo 1", { azimuth } = photos[photo], turn = (azimuth * Math.PI) / 180;
        const far: Spot = [-Math.sin(turn) * 6, 0, -Math.cos(turn) * 6];
        const answer = solvePhotos3D({ ...input, places: [
            { name: "near", photo, pixel: mark(photo, [0, 0, 0]), on: "ground" }, { name: "far", photo, pixel: mark(photo, far), on: "ground" },
            { name: "sky", photo, pixel: mark(photo, [0, 1, 0]), on: { distance: 0.01, from: "nose" } }, { name: "after it", photo, pixel: [600, 450], on: { beside: "sky" } },
        ] });
        const [near, off] = answer.places;
        expect(answer.places.map(({ name }) => name)).toEqual(["near", "far"]);
        expect(off.within!).toBeGreaterThan(5 * near.within!);
        expect(off.slant!).toBeLessThan(near.slant!);
        expect(warned(answer)).toContain('"sky" has no place: from its pixel in photo "photo 1" the line of sight does not meet what it is said to lie on.');
        expect(warned(answer)).toContain('"after it" has no place, because what it lies on has none.');
    });

    it("moves nothing in the answer, and is no surer of the middle for a point that one photo sees", () => {
        const { input, mark, thing } = setup(9300), bare = solvePhotos3D(input);
        const { places, ...rest } = solvePhotos3D({ ...input, places: [{ name: "one", photo: "photo 1", pixel: mark("photo 1", thing.spots.nose), on: "middle" }] });
        expect(places.length).toBe(1);
        expect(rest.points).toEqual(bare.points);
        // No z is said of anything: it counts from the middle of what two photos see.
        const loose = input.points.map(({ at: _, within: __, ...point }) => point), nose = loose.find(({ name }) => name === "nose")!;
        const crown = (points: PhotoPoint3D[]) => solvePhotos3D({ ...input, points }).points.find(({ name }) => name === "crown")!.within!;
        expect(crown([...loose, { ...nose, name: "lone", pixels: { "photo 1": [300, 200] } }])).toBeLessThan(1.5 * crown(loose));
    });

    it("refuses a place it cannot work out", () => {
        const { input } = setup(9400), refusal = (...places: unknown[]) => code({ ...input, places: places as PhotoInput3D["places"] }), pixel = [600, 450], photo = "photo 1";
        expect(refusal({ name: "a", photo, pixel })).toContain('INVALID_POINT The place "a" needs what it lies `on`');
        expect(refusal({ name: "a", photo, pixel, on: { plane: ["nose", "crown"] } })).toContain("needs what it lies `on`");
        expect(refusal({ name: "a", photo, pixel, on: { z: "tail" } })).toContain('"tail"');
        expect(refusal({ name: "a", pixel, on: "ground" })).toContain('INVALID_PHOTO The place "a" needs the `photo` its pixel is in');
        expect(refusal({ name: "a", photo, pixel: [1300, 450], on: "ground" })).toContain("outside photo");
        expect(refusal({ name: "nose", photo, pixel, on: "ground" })).toContain('Two places are named "nose"');
        expect(refusal({ name: "a", at: [1, 2] })).toContain("three numbers");
    });
});
