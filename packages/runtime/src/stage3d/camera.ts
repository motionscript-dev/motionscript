import { stageCamera3D, type CameraData3D } from "@motionscript/core";
import type { Photo3D, PhotoFrame3D, PhotoInput3D, PhotoOn3D, PhotoPoint3D, PhotoSolution3D, PhotoSpot3D } from "@motionscript/core/photo3d";
import { Stage3DError } from "./error";
import { round } from "./subject";

export interface PictureSize3D {
    width: number;
    height: number;
}

/** A photo as {@link solveStagePhotos3D} answers it: what the file said of it (its picture, its outline) stays with it. */
export interface StagePhotoEntry3D extends PictureSize3D {
    name: string;
    [key: string]: unknown;
}

/** The cameras of photos and the places of what was marked in them, and the photos themselves. */
export type StagePhotoSolution3D = { photos: StagePhotoEntry3D[] } & PhotoSolution3D;

export interface StagePhotoOptions3D {
    /** The size of a photo that does not say it: `entry` is what was written of it, with its `file` where it has one. */
    sizeOf?: (entry: Readonly<Record<string, unknown>>) => PictureSize3D | null;
    /** Of the only photo, in degrees from top to bottom. */
    fov?: number;
    level?: boolean;
}

/** A camera as someone wrote it down, and what is known of the picture it belongs to. */
export interface GivenCamera3D {
    camera: CameraData3D;
    size: PictureSize3D | null;
    /** Of a photo cut off centre: the whole picture `camera` draws, and where in it the photo is. */
    frame?: PhotoFrame3D;
    /** Of a camera solved from marks: how far off it may be, 9 times in 10, its view in degrees and its distance as a share. A comparison does not move such a camera. */
    within?: { direction: number; distance: number };
    /** The marks it was solved from, and how far off they are on average, in pixels. */
    marks?: { count: number; error: number };
    /** What to doubt in it. */
    notes?: string[];
}

/** The one photo of a file that lists none. */
const ONLY = "photo";
const ONE = '{ "size": [1600, 1200], "points": [{ "name": "left ear", "pixel": [412, 288], "at": [-0.04, 0.22, 0] }, …], "relations": [{ "mirrored": ["left ear", "right ear"] }, { "ground": ["left paw"] }] }';
const MANY = '{ "photos": [{ "name": "front", "file": "front.jpg" }, { "name": "side", "file": "side.jpg" }], "points": [{ "name": "left ear", "pixels": { "front": [412, 288], "side": [301, 240] } }, …], "relations": [{ "distance": 0.24, "between": ["left ear", "left paw"] }] }';

const PLACES = '"places": [{ "name": "sill left", "photo": "front", "pixel": [612, 540], "on": { "z": "wall front left" } }, { "name": "hidden corner", "at": [1.2, 0, -0.8] }].';

/**
 * The cameras photos were taken from and the places of the points marked in them, found together, from the JSON the CLI's
 * `camera` reads: one photo (`size`, and `points` with a `pixel` each) or several (`photos`, and `points` with `pixels`
 * by photo). `at` is a guess unless `within` is 0, which may be said for all points at once.
 */
export async function solveStagePhotos3D(json: Readonly<Record<string, unknown>>, options: StagePhotoOptions3D = {}): Promise<StagePhotoSolution3D> {
    if (Array.isArray(json)) throw new Stage3DError("That is a list, and not the photos with what was marked in them.", "INVALID_POINT", `Put it in an object: ${ONE}`);
    const { input, entries } = readPhotos(json, options), unread = unreadKeys(json);
    // Only who solves a camera loads the solver.
    const { solvePhotos3D } = await import("@motionscript/core/photo3d");
    try {
        const solution = solvePhotos3D(input);
        return { photos: entries, ...solution, warnings: [...unread, ...solution.warnings] };
    } catch (error) {
        const { name, message, code } = error as { name?: string; message: string; code: string };
        throw name === "PhotoSolveError" ? new Stage3DError(message, code) : error;
    }
}

/** What was marked in one photo of the JSON {@link solveStagePhotos3D} reads, or answers, to draw over it. */
export function photoMarks3D(json: Readonly<Record<string, unknown>>, photo?: string): { name: string; pixel: [number, number] }[] {
    return (Array.isArray(json.points) ? json.points : []).filter(isRecord).flatMap((point, i) => {
        const solved = Array.isArray(point.marks) ? (point.marks as { photo: string; pixel: unknown }[]).find((mark) => photo === undefined || mark.photo === photo) : undefined;
        const pixel = solved ? solved.pixel : json.photos === undefined ? point.pixel : isRecord(point.pixels) && photo !== undefined ? point.pixels[photo] : undefined;
        const name = typeof point.name === "string" ? point.name : `point ${i + 1}`;
        return pixel === undefined || pixel === null ? [] : [{ name, pixel: pair(pixel, `"${name}" needs \`pixel\``) }];
    });
}

const PHOTO_KEYS = ["name", "file", "size", "width", "height", "fov", "crop", "from", "lines", "circles", "outline", "rough", "mask", "hidden"];
const KEYS = {
    file: ["photos", "points", "relations", "measure", "places", "within", "level", "sameLens", "turntable", ...PHOTO_KEYS],
    photo: PHOTO_KEYS,
    point: ["name", "pixel", "pixels", "at", "within"],
    place: ["name", "photo", "pixel", "on", "at"],
};

/** What was written under a name nothing reads, which would else be left out without a word. */
function unreadKeys(json: Readonly<Record<string, unknown>>): string[] {
    const found = new Map<string, readonly string[]>();
    const look = (entry: unknown, known: readonly string[], where: string) => {
        if (isRecord(entry)) for (const key of Object.keys(entry)) if (!known.includes(key) && !/^(_|\$|notes?$|comments?$)/.test(key)) found.set(`\`${key}\` ${where}`, known);
    };
    look(json, KEYS.file, "in the file");
    if (Array.isArray(json.photos)) json.photos.forEach((photo) => look(photo, KEYS.photo, "of a photo"));
    if (Array.isArray(json.points)) json.points.forEach((point) => look(point, KEYS.point, "of a point"));
    if (Array.isArray(json.places)) json.places.forEach((place) => look(place, KEYS.place, "of a place"));
    return [...found].map(([key, known]) => `${key} is not read. What is: ${known.map((name) => `\`${name}\``).join(", ")}.`);
}

function readPhotos(json: Readonly<Record<string, unknown>>, { sizeOf, fov, level }: StagePhotoOptions3D): { input: PhotoInput3D; entries: StagePhotoEntry3D[] } {
    const several = json.photos !== undefined;
    const written = several ? json.photos : [Object.fromEntries(["file", "size", "fov", "crop", "from", "lines", "circles", "outline", "rough", "mask", "hidden"].flatMap((key) => (json[key] === undefined ? [] : [[key, json[key]]])))];
    if (!Array.isArray(written) || !written.every(isRecord)) throw new Stage3DError("`photos` is no list of photos.", "INVALID_PHOTO", MANY);
    const photos = written.map((entry, i): Photo3D => {
        const name = typeof entry.name === "string" ? entry.name : several ? undefined : ONLY;
        if (!name) throw new Stage3DError(`photos[${i}] needs a \`name\`.`, "INVALID_PHOTO", MANY);
        const size = sizeIn(entry.size) ?? sizeIn(entry) ?? sizeOf?.(entry) ?? null;
        if (!size) throw new Stage3DError(`The size of ${several ? `photo "${name}"` : "the picture the pixels were read from"} is not known.`, "NO_SIZE", 'Say "size": [width, height].');
        return {
            name, width: size.width, height: size.height,
            fov: (several ? undefined : fov) ?? entry.fov as number | undefined,
            crop: cropIn(entry.crop, name), from: entry.from as Photo3D["from"],
            lines: listIn(entry.lines, "lines", name)?.map((line) => ({ from: pair(line.from, `A line in "${name}" needs \`from\``), to: pair(line.to, `A line in "${name}" needs \`to\``), along: String(line.along ?? "y") })),
            circles: listIn(entry.circles, "circles", name)?.map((circle) => ({
                pixels: (Array.isArray(circle.pixels) ? circle.pixels : []).map((pixel) => pair(pixel, `A circle in "${name}" needs \`pixels\``)),
                center: circle.center as string | undefined, radius: circle.radius as number | undefined,
            })),
        };
    });
    if (!Array.isArray(json.points)) throw new Stage3DError("There is no `points` list.", "INVALID_POINT", several ? MANY : ONE);
    const points = json.points.map((entry: unknown, i): PhotoPoint3D => {
        if (!isRecord(entry)) throw new Stage3DError(`points[${i}] is no point.`, "INVALID_POINT", several ? MANY : ONE);
        const name = typeof entry.name === "string" ? entry.name : `point ${i + 1}`;
        const how = `"${name}" needs`;
        if (several && !isRecord(entry.pixels)) throw new Stage3DError(`${how} \`pixels\`, one [x, y] for each photo that shows it.`, "INVALID_POINT", MANY);
        const pixels = several ? Object.fromEntries(Object.entries(entry.pixels as object).filter(([, pixel]) => pixel !== null).map(([photo, pixel]) => [photo, pair(pixel, `${how} \`pixels.${photo}\``)])) : { [photos[0].name]: pair(entry.pixel, `${how} \`pixel\``) };
        const at = entry.at === undefined || entry.at === null ? undefined : placeIn(entry.at);
        if (at === null) throw new Stage3DError(`${how} \`at\` as three numbers, or null for one that is not known.`, "INVALID_POINT", several ? MANY : ONE);
        return { name, pixels, at, within: (entry.within ?? json.within) as PhotoPoint3D["within"] };
    });
    if (json.places !== undefined && !(Array.isArray(json.places) && json.places.every(isRecord))) throw new Stage3DError("`places` is no list of places.", "INVALID_POINT", PLACES);
    const places = (json.places as Record<string, unknown>[] | undefined)?.map((entry, i): PhotoSpot3D => {
        if (typeof entry.name !== "string") throw new Stage3DError(`places[${i}] needs a \`name\`.`, "INVALID_POINT", PLACES);
        const { name } = entry;
        if (entry.pixel === undefined) return { name, at: (Array.isArray(entry.at) ? entry.at : isRecord(entry.at) ? ["x", "y", "z"].map((key) => (entry.at as Record<string, unknown>)[key]) : []) as unknown as readonly [number, number, number] };
        return { name, photo: entry.photo as string | undefined, pixel: pair(entry.pixel, `The place "${name}" needs \`pixel\``), on: entry.on as PhotoOn3D };
    });
    const flag = (key: string) => json[key] === true;
    return {
        input: {
            photos, points, relations: (json.relations ?? []) as PhotoInput3D["relations"], measure: json.measure as PhotoInput3D["measure"], places,
            level: level || flag("level"), sameLens: flag("sameLens"), turntable: flag("turntable"),
        },
        entries: photos.map(({ name, width, height }, i) => ({ ...written[i], name, size: undefined, width, height })),
    };
}

/** An answer in a few lines: what to doubt first, then the cameras, the places and sizes, and what would help most. */
export function describePhotos3D(solution: StagePhotoSolution3D): string[] {
    const several = solution.cameras.length > 1;
    const plus = (within: number | null, unit = "", digits = 3) => (within === null ? " (not settled)" : within === 0 ? "" : ` ±${round(within, digits)}${unit}`);
    const xyz = (v: { x: number; y: number; z: number }) => `${round(v.x)}, ${round(v.y)}, ${round(v.z)}`;
    return [
        ...solution.warnings.map((warning) => `warning: ${warning}`),
        ...solution.cameras.flatMap(({ photo, stage, roll, within, error, frame }) => [
            `${several ? `"${photo}": ` : ""}orbit ${round(stage.orbit, 1)}${plus(within.orbit, "°", 1)}, elevation ${round(stage.elevation, 1)}${plus(within.elevation, "°", 1)}, distance ${round(stage.distance)}${plus(within.distance)}, target [${xyz(stage.target)}], fov ${round(stage.fov, 1)}${plus(within.fov, "°", 1)}`,
            `  rolled ${round(roll, 1)}°; the view is within ${within.direction === null ? "no known angle" : `${round(within.direction, 1)}°`}; marks ${round(error.mean, 1)} px off on average, ${round(error.max, 1)} at worst${frame ? `; cut out of a ${frame.width}x${frame.height} picture at ${frame.x}, ${frame.y}` : ""}`,
        ]),
        "The ± hold 9 times in 10 if each mark is on the spot its name says.",
        "Places (x, y, z), and how far each mark is from where the answer sees it:",
        ...solution.points.map(({ name, at, within, moved, marks, elsewhere = [] }) => {
            const step = moved && Math.hypot(...moved);
            const seen = marks.map((mark) => `${several ? `${mark.photo} ` : ""}${mark.off ? `${round(Math.hypot(...mark.off), 1)} px` : "behind the camera"}${mark.wrong ? " <- does not fit, left out" : mark.unchecked ? " (unchecked)" : ""}`);
            return `  ${name}: ${xyz(at)}${plus(within)}${step && step > 5e-4 ? `, moved ${moved.map((v) => round(v)).join(", ")}` : ""}; ${seen.join(", ")}${elsewhere.map(({ photo, pixel }) => `; ${photo} has it at ${pixel.map((v) => round(v, 0)).join(", ")}, not marked`).join("")}`;
        }),
        ...(solution.places?.length ? ["Read off the photos, if each lies on what it was said to, and where each photo has it, hidden or not:"] : []),
        ...(solution.places ?? []).map(({ name, at, within, seen }) => `  ${name}: ${xyz(at)}${plus(within)}; ${seen.map(({ photo, pixel, within: off, inside }) => (inside ? `${several ? `${photo} ` : ""}${pixel.map((v) => round(v, 0)).join(", ")}${plus(off, " px", 1)}` : `outside ${several ? photo : "the photo"}`)).join("; ")}`),
        ...(solution.sizes.length + solution.circles.length > 0 ? ["Sizes:"] : []),
        ...solution.sizes.map(({ between: [a, b], distance, within }) => `  ${a} to ${b}: ${round(distance)}${plus(within)}`),
        ...solution.circles.map(({ photo, radius, within }) => `  circle${several ? ` in ${photo}` : ""}: radius ${round(radius)}${plus(within)}`),
        ...(solution.improve.length > 0 ? ["What would help most:", ...solution.improve.map((line) => `  ${line}`)] : []),
    ];
}

/**
 * A camera from JSON: what {@link solveStagePhotos3D} answers (of several photos the one called `photo`), an engine camera
 * (it has a `type`), or a 3D stage's props (`orbit`, `elevation`, `distance`, `target`, and `lens` or `fov`).
 */
export function givenCamera3D(json: Record<string, unknown>, photo?: string): GivenCamera3D {
    if (Array.isArray(json.cameras)) return solvedCamera(json as unknown as Pick<PhotoSolution3D, "cameras" | "flipped">, photo);
    const size = sizeIn(json.size);
    const from = (json.camera ?? json) as Record<string, unknown>;
    const numbers = ["orbit", "elevation", "distance", "fov", "lens"].filter((key) => from[key] !== undefined && !Number.isFinite(from[key]));
    if (numbers.length > 0) throw new Stage3DError(`\`${numbers[0]}\` is ${JSON.stringify(from[numbers[0]])}, which is no number.`, "INVALID_CAMERA", STAGE);
    const vector = (v: unknown) => typeof v === "object" && v !== null;
    if (from.type === undefined && (from.distance !== undefined || from.orbit !== undefined)) {
        return { size, camera: stageCamera3D({ orbit: 35, elevation: 20, distance: 8, ...from } as Parameters<typeof stageCamera3D>[0]) };
    }
    if (vector(from.position) || vector(from.target) || from.orbit !== undefined || from.distance !== undefined) {
        const aimed = [from.target, from.lookAt, from.quaternion, from.rotation].some(vector) || from.orbit !== undefined;
        const notes = aimed ? undefined : ["The camera has a `position` and nothing to look at, so it looks along -z. Give it a `lookAt`, a `quaternion` or a `rotation`."];
        return { size, camera: { type: "perspective", ...from } as CameraData3D, ...(notes && { notes }) };
    }
    throw new Stage3DError("That is no camera.", "INVALID_CAMERA", STAGE);
}

const STAGE = 'Give what `camera` wrote, or a 3D stage\'s props: { "orbit": 60, "elevation": 20, "distance": 12, "target": [0, 1, 0], "lens": 50 }.';

function solvedCamera({ cameras, flipped }: { cameras: PhotoSolution3D["cameras"]; flipped?: string[] }, photo: string | undefined): GivenCamera3D {
    const found = photo === undefined && cameras.length === 1 ? cameras[0] : cameras.find((camera) => camera.photo === photo);
    if (!found) throw new Stage3DError(photo === undefined ? "Those are the cameras of several photos." : `There is no camera of a photo "${photo}".`, "INVALID_CAMERA", `Name one of ${cameras.map((camera) => `"${camera.photo}"`).join(", ")}.`);
    const { camera, size, frame, within, stage, marks, error } = found as typeof found & { error?: { mean: number } };
    return {
        camera, size, ...(frame && { frame }),
        within: { direction: within.direction ?? 20, distance: within.distance === null ? 0.3 : within.distance / stage.distance },
        // Of an answer someone cut down to the camera itself there is none.
        ...(error && { marks: { count: marks, error: error.mean } }),
        // Of two photos either may be the flipped one, and the first was turned.
        ...(flipped?.[0] === found.photo && { notes: ["The photo was found to be flipped left to right, and this is the camera of the photo flipped back. Flip the picture and its mask, and mark it again, before you go by this comparison."] }),
    };
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** `[1600, 1200]` or `{ width, height }`. */
function sizeIn(value: unknown): PictureSize3D | null {
    const [width, height] = Array.isArray(value) ? value as unknown[] : isRecord(value) ? [value.width, value.height] : [];
    return typeof width === "number" && typeof height === "number" && width > 0 && height > 0 ? { width, height } : null;
}

function cropIn(value: unknown, name: string): Photo3D["crop"] {
    if (value === undefined || value === false) return undefined;
    if (value === true) return true;
    const size = isRecord(value) ? sizeIn(value.size) ?? sizeIn(value) : null;
    if (!size) throw new Stage3DError(`The \`crop\` of photo "${name}" is neither true nor the whole picture's size and where in it the photo is.`, "INVALID_PHOTO", '"crop": true, or "crop": { "width": 4000, "height": 3000, "x": 900, "y": 400 }.');
    const { x = 0, y = 0 } = value as { x?: number; y?: number };
    return { ...size, x, y };
}

function listIn(value: unknown, key: string, name: string): Record<string, unknown>[] | undefined {
    if (value === undefined) return undefined;
    if (Array.isArray(value) && value.every(isRecord)) return value;
    throw new Stage3DError(`\`${key}\` of photo "${name}" is no list.`, "INVALID_PHOTO", key === "lines" ? '"lines": [{ "from": [120, 40], "to": [122, 700], "along": "y" }].' : '"circles": [{ "pixels": [[300, 500], …], "radius": 0.04 }].');
}

/** `[1, 2]` or `{ x: 1, y: 2 }`. */
function pair(value: unknown, needs: string): [number, number] {
    const [x, y] = Array.isArray(value) && value.length === 2 ? value as unknown[] : isRecord(value) ? [value.x, value.y] : [];
    if (typeof x === "number" && typeof y === "number" && Number.isFinite(x) && Number.isFinite(y)) return [x, y];
    throw new Stage3DError(`${needs} as two numbers, [x, y] from the photo's top left.`, "INVALID_POINT", ONE);
}

function placeIn(value: unknown): [number | null, number | null, number | null] | null {
    const list = Array.isArray(value) ? value as unknown[] : isRecord(value) ? ["x", "y", "z"].map((key) => value[key] ?? null) : [];
    return list.length === 3 && list.every((v) => v === null || (typeof v === "number" && Number.isFinite(v))) ? list as [number | null, number | null, number | null] : null;
}
