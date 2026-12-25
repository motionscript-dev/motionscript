import { applyMatrix4, invert4, multiply4, perspective4, transformMatrix4, type Matrix4 } from "@/render3d/matrix4";
import type { PhotoCamera3D, PhotoInput3D, PhotoPoint3D, PhotoRelation3D, PhotoSolution3D } from "@/photo3d/types";

/** Made-up things and photos of them. Projected with the matrices picking uses, none of which the solver shares. */

export type Spot = [number, number, number];

export function random(seed: number) {
    let state = seed >>> 0;
    const next = () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return state / 4294967296;
    };
    return { next, normal: () => Math.sqrt(-2 * Math.log(next() + 1e-12)) * Math.cos(2 * Math.PI * next()) };
}
export type Random = ReturnType<typeof random>;

export const WIDTH = 1200, HEIGHT = 900;

export interface View {
    matrix: Matrix4;
    /** About +y from +z, in degrees. */
    azimuth: number;
    elevation: number;
    fov: number;
    see(p: Spot): [number, number];
}

export function view({ azimuth, elevation, fov, roll = 0, middle = [0, 0, 0] }: { azimuth: number; elevation: number; fov: number; roll?: number; middle?: Spot }): View {
    const distance = 1.3 / Math.tan((fov * Math.PI) / 360), a = (azimuth * Math.PI) / 180, e = (elevation * Math.PI) / 180;
    const position = { x: middle[0] + Math.sin(a) * Math.cos(e) * distance, y: middle[1] + Math.sin(e) * distance, z: middle[2] + Math.cos(a) * Math.cos(e) * distance };
    const matrix = transformMatrix4({ position, rotation: { x: -elevation, y: azimuth, z: roll, order: "YXZ" } }, null);
    const through = multiply4(perspective4(fov, WIDTH / HEIGHT, 0.01, 1000), invert4(matrix)!);
    return {
        matrix, azimuth, elevation, fov,
        see([x, y, z]) {
            const clip = applyMatrix4(through, { x, y, z });
            return [WIDTH / 2 + (clip.x / clip.w) * (WIDTH / 2), HEIGHT / 2 - (clip.y / clip.w) * (HEIGHT / 2)];
        },
    };
}

export interface Thing {
    spots: Record<string, Spot>;
    relations: PhotoRelation3D[];
}

/** Alike on both sides: four pairs, two of them on the ground, and two spots in the middle. */
export function creature({ next }: Random): Thing {
    const w = 0.3 + next() * 0.5, d = 0.5 + next() * 0.5, h = 0.7 + next() * 0.5;
    const spots: Record<string, Spot> = {};
    const pair = (name: string, x: number, y: number, z: number) => {
        spots[`${name} left`] = [(-x * w) / 2, y * h, (z * d) / 2];
        spots[`${name} right`] = [(x * w) / 2, y * h, (z * d) / 2];
    };
    pair("foot", 0.6 + next() * 0.4, 0, 0.6 + next() * 0.4);
    pair("heel", 0.6 + next() * 0.4, 0, -0.6 - next() * 0.4);
    pair("side", 0.7 + next() * 0.3, 0.3 + next() * 0.3, next() - 0.5);
    pair("top", 0.4 + next() * 0.5, 0.75 + next() * 0.2, next() - 0.5);
    spots.crown = [0, h, (next() - 0.5) * d * 0.6];
    spots.nose = [0, h * (0.4 + next() * 0.4), d * (0.4 + next() * 0.15)];
    return {
        spots,
        relations: [
            ...["foot", "heel", "side", "top"].map((name) => ({ mirrored: [`${name} left`, `${name} right`] as [string, string] })),
            { middle: ["crown", "nose"] }, { ground: ["foot left", "foot right", "heel left", "heel right"] },
        ],
    };
}

/** Ten spots in a box, with nothing to say of them. */
export const cloud = ({ next }: Random, count = 10): Thing => ({
    spots: Object.fromEntries(Array.from({ length: count }, (_, i) => [`p${i}`, [next() - 0.5, (next() - 0.5) * 1.2, next() - 0.5] as Spot])), relations: [],
});

/** Guessed by eye, `off` a deviation: both sides alike, the feet on the ground. */
export function guess({ normal }: Random, spots: Record<string, Spot>, off: number): Record<string, Spot> {
    const out: Record<string, Spot> = {};
    for (const [name, spot] of Object.entries(spots)) {
        const twin = name.endsWith(" right") ? out[name.replace(" right", " left")] : undefined;
        out[name] = twin ? [-twin[0], twin[1], twin[2]] : spot.map((v, axis) => (v === 0 && axis < 2 ? 0 : v + normal() * off)) as Spot;
    }
    return out;
}

/** What someone would write down of `thing` in `views`, with marks `px` a deviation off. */
export function marked({ normal }: Random, thing: Thing, views: Readonly<Record<string, View>>, { px, guesses, within }: { px: number; guesses?: Record<string, Spot>; within?: number }): { input: PhotoInput3D; points: PhotoPoint3D[] } {
    const points = Object.entries(thing.spots).map(([name, spot]): PhotoPoint3D => ({
        name,
        pixels: Object.fromEntries(Object.entries(views).map(([photo, { see }]) => { const [x, y] = see(spot); return [photo, [x + normal() * px, y + normal() * px]]; })),
        ...(guesses && { at: guesses[name] }), within,
    }));
    return { points, input: { photos: Object.keys(views).map((name) => ({ name, width: WIDTH, height: HEIGHT })), points, relations: thing.relations } };
}

/** Degrees between where the photo was taken from and where the answer says. */
export function awayFrom(truth: View, { camera }: PhotoCamera3D): number {
    const solved = transformMatrix4(camera, null);
    const cos = [8, 9, 10].reduce((sum, i) => sum + truth.matrix[i] * solved[i], 0);
    return (Math.acos(Math.min(1, cos)) * 180) / Math.PI;
}

/** The median error of the distances between the spots after the best scale, as a share. */
export function shapeError(thing: Thing, { points }: PhotoSolution3D): number {
    const found = points.map(({ at }) => [at.x, at.y, at.z]), truth = points.map(({ name }) => thing.spots[name]);
    const spans = (list: readonly (readonly number[])[]) => list.flatMap((a, i) => list.slice(0, i).map((b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])));
    const a = spans(found), b = spans(truth);
    const scale = a.reduce((sum, v, i) => sum + v * b[i], 0) / a.reduce((sum, v) => sum + v * v, 0);
    return median(a.map((v, i) => Math.abs((v * scale) / b[i] - 1)));
}

export const median = (list: readonly number[]) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];
