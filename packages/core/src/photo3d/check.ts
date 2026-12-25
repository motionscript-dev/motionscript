import { focalSaid, refuse } from "./problem";
import type { PhotoInput3D, PhotoOn3D, PhotoRelation3D } from "./types";

const finite = (list: readonly unknown[]) => list.every((v) => typeof v === "number" && Number.isFinite(v));
const quoted = (names: readonly string[]) => names.map((name) => `"${name}"`).join(", ");

/** The points a relation is about. */
export function namesIn(relation: PhotoRelation3D): readonly string[] {
    if ("distance" in relation) return relation.between;
    for (const key of Object.keys(LEAST) as (keyof typeof LEAST)[]) if (key in relation) return (relation as Record<string, readonly string[]>)[key];
    return [];
}

const LEAST = { mirrored: 2, middle: 1, ground: 1, above: 2, level: 2, line: 3, plane: 4, nearer: 2 };

/** Refuses what cannot be read or cannot be right, naming it. */
export function checkInput(input: PhotoInput3D): void {
    const { photos, points, relations = [], measure = [] } = input;
    if (photos.length === 0) refuse("INVALID_PHOTO", "There is no photo.");
    if (photos.length > 6) refuse("INVALID_PHOTO", `There are ${photos.length} photos, and 6 are the most solved together. Take those that show the most points from the most different sides.`);
    const known = new Set(photos.map((photo) => photo.name));
    if (known.size < photos.length) refuse("INVALID_PHOTO", "Two photos have one name.");
    for (const photo of photos) {
        const { name, width, height, fov, crop } = photo;
        if (!(width > 0) || !(height > 0)) refuse("INVALID_PHOTO", `The width and height of photo "${name}" must be above 0.`);
        if (fov !== undefined && !(fov >= 1 && fov <= 150)) refuse("INVALID_PHOTO", `The field of view of photo "${name}" must be 1 to 150 degrees.`);
        if (typeof crop === "object" && !(finite([crop.x, crop.y]) && crop.width >= width && crop.height >= height)) refuse("INVALID_PHOTO", `The crop of photo "${name}" needs the whole picture's width and height, at least its own, and x and y.`);
        const inside = ([x, y]: readonly [number, number], what: string) => {
            if (!finite([x, y])) refuse("INVALID_POINT", `${what} in photo "${name}" needs a pixel [x, y].`);
            if (x < -1 || y < -1 || x > width + 1 || y > height + 1) {
                refuse("INVALID_POINT", `${what} is marked at ${x}, ${y}, outside photo "${name}", which is ${width} x ${height}. Read the pixels from the picture as it is now: a copy of another size has others.`);
            }
        };
        for (const point of points) if (point.pixels[name]) inside(point.pixels[name], `"${point.name}"`);
        for (const line of photo.lines ?? []) {
            inside(line.from, "A line");
            inside(line.to, "A line");
            const length = Math.hypot(line.from[0] - line.to[0], line.from[1] - line.to[1]), least = 0.02 * Math.max(width, height);
            if (length < least) refuse("INVALID_POINT", `A line along ${line.along} in photo "${name}" is ${length.toFixed(0)} px long, too short to say a direction: it takes ${Math.ceil(least)} px, and more is better.`);
        }
        for (const circle of photo.circles ?? []) {
            if (circle.pixels.length < 5) refuse("INVALID_POINT", `A circle in photo "${name}" needs 5 spots on it at least, spread over what shows.`);
            circle.pixels.forEach((pixel) => inside(pixel, "A circle"));
            if (circle.radius !== undefined && !(circle.radius > 0)) refuse("INVALID_POINT", "A circle's radius must be above 0.");
        }
    }
    const names = new Set<string>();
    for (const point of points) {
        if (names.has(point.name)) refuse("INVALID_POINT", `Two points are named "${point.name}". One point has its pixel in each photo that shows it.`);
        names.add(point.name);
        const at = point.at?.filter((v) => v !== null);
        if (at && (point.at!.length !== 3 || !finite(at))) refuse("INVALID_POINT", `"${point.name}" needs \`at\` as three numbers, or null for one that is not known.`);
        const within = typeof point.within === "object" ? point.within : [point.within ?? 0];
        if (!finite(within) || within.some((v) => v < 0)) refuse("INVALID_POINT", `"${point.name}" needs \`within\` as 0 or more.`);
        for (const photo of Object.keys(point.pixels)) if (!known.has(photo)) refuse("INVALID_PHOTO", `"${point.name}" is marked in a photo "${photo}", which is not among ${quoted([...known])}.`);
    }
    const check = (list: readonly string[], what: string) => {
        const gone = list.filter((name) => !names.has(name));
        if (gone.length > 0) refuse("INVALID_RELATION", `${what} names ${quoted(gone)}, which no point is called. ${names.size === 0 ? "There are no points." : `There are ${quoted([...names])}.`}`);
    };
    for (const relation of relations) {
        const key = Object.keys(relation).find((name) => name in LEAST || name === "distance");
        if (!key) refuse("INVALID_RELATION", `${JSON.stringify(relation)} is no relation. There are mirrored, middle, ground, above, level, line, plane, nearer and distance.`);
        const list = namesIn(relation);
        const least = key === "distance" ? 2 : LEAST[key as keyof typeof LEAST];
        if (!Array.isArray(list) || new Set(list).size < least || (["distance", "mirrored", "nearer"].includes(key) && list.length !== 2)) refuse("INVALID_RELATION", `\`${key}\` takes ${key === "distance" ? "`between` with two points" : key === "mirrored" || key === "nearer" ? "two points" : `${least} points or more`}.`);
        if (key === "distance" && !((relation as { distance: number }).distance > 0)) refuse("INVALID_RELATION", "A distance must be above 0.");
        check(list, `\`${key}\``);
        if ("nearer" in relation) {
            const { photo, nearer } = relation;
            if (photo === undefined ? photos.length > 1 : !known.has(photo)) refuse("INVALID_RELATION", `\`nearer\` needs the \`photo\` it is seen in: one of ${quoted([...known])}.`);
            const shown = nearer.filter((name) => !points.find((point) => point.name === name)!.pixels[photo ?? photos[0].name]);
            if (shown.length > 0) refuse("INVALID_RELATION", `\`nearer\` names ${quoted(shown)}, which photo "${photo ?? photos[0].name}" does not show.`);
        }
    }
    for (const spot of input.places ?? []) {
        if (names.has(spot.name)) refuse("INVALID_POINT", `Two places are named "${spot.name}".`);
        if ("at" in spot) {
            if (!Array.isArray(spot.at) || spot.at.length !== 3 || !finite(spot.at)) refuse("INVALID_POINT", `The place "${spot.name}" needs \`at\` as three numbers.`);
        } else {
            const photo = photos.find((one) => one.name === spot.photo) ?? (spot.photo === undefined && photos.length === 1 ? photos[0] : undefined);
            if (!photo) refuse("INVALID_PHOTO", `The place "${spot.name}" needs the \`photo\` its pixel is in: one of ${quoted([...known])}.`);
            const [x, y] = spot.pixel;
            if (!finite([x, y]) || x < 0 || y < 0 || x > photo.width || y > photo.height) refuse("INVALID_POINT", `The place "${spot.name}" is at ${x}, ${y}, outside photo "${photo.name}", which is ${photo.width} x ${photo.height}.`);
            check(namesOn(spot.on, spot.name), `What the place "${spot.name}" lies \`on\``);
        }
        names.add(spot.name);
    }
    for (const pair of measure) check(pair, "`measure`");
    for (const photo of photos) for (const circle of photo.circles ?? []) if (circle.center !== undefined) check([circle.center], "A circle's `center`");

    if (input.sameLens || input.turntable) {
        const [first, ...rest] = photos.filter((photo) => photo.fov !== undefined);
        const other = rest.find((photo) => Math.abs(focalSaid(photo) - focalSaid(first)) > 0.02);
        if (other) refuse("INVALID_PHOTO", `The photos "${first.name}" and "${other.name}" are said to be taken through one lens, and their \`fov\` are of two. Give one, or leave out \`${input.turntable ? "turntable" : "sameLens"}\`.`);
    }
    for (const photo of photos) {
        const marks = points.flatMap((point) => (point.pixels[photo.name] ? [point.pixels[photo.name]] : [])), long = Math.max(photo.width, photo.height);
        const wide = Math.max(0, ...[0, 1].map((i) => Math.max(...marks.map((mark) => mark[i])) - Math.min(...marks.map((mark) => mark[i]))));
        if (marks.length > 2 && wide < 0.01 * long) refuse("INVALID_POINT", `All marks in photo "${photo.name}" are within ${wide.toFixed(0)} px of each other: that says nothing of where it was taken from.`);
    }
    if (photos.length === 1) checkOne(input);
    else for (const photo of photos) {
        const count = points.filter((point) => point.pixels[photo.name]).length;
        if (count < 3) refuse("TOO_FEW_POINTS", count === 0 ? `No point is marked in photo "${photo.name}": mark 3 at least, 6 or more are better, or leave the photo out.` : `Photo "${photo.name}" shows ${count} of the points; 3 are needed, and 6 or more are better.`);
    }
}

/** The places that what a spot lies on is told by. */
function namesOn(on: PhotoOn3D, name: string): readonly string[] {
    const said: Record<string, unknown> = typeof on === "object" ? { ...on } : {}, axis = said.x ?? said.y ?? said.z;
    if (on === "ground" || on === "middle" || (typeof axis === "number" && Number.isFinite(axis))) return [];
    if (typeof axis === "string") return [axis];
    if (typeof said.beside === "string") return [said.beside];
    if (Array.isArray(said.plane) && new Set(said.plane).size > 2) return said.plane as string[];
    if (typeof said.from === "string" && (said.distance as number) > 0) return [said.from];
    return refuse("INVALID_POINT", `The place "${name}" needs what it lies \`on\`: "ground", "middle", { "y": 0.9 } or { "z": "a named point" }, { "plane": ["a", "b", "c"] }, { "beside": "a named point" } (as far from the camera), or { "distance": 0.3, "from": "a named point" }.`);
}

function checkOne({ photos: [photo], points, relations = [] }: PhotoInput3D): void {
    const marked = points.filter((point) => point.pixels[photo.name]);
    if (marked.length < 4) refuse("TOO_FEW_POINTS", `${marked.length} points are marked; 4 are needed, and 8 or more are better.`);
    const placed = marked.flatMap(({ at }) => (at && at.every((v) => v !== null) ? [at as readonly [number, number, number]] : []));
    const said = relations.length + (photo.lines?.length ?? 0) + (photo.circles?.length ?? 0);
    if (placed.length < 4 && said === 0) refuse("TOO_FEW_POINTS", "One photo says nothing of depth by itself. Guess the place of 4 points at least (`at`), say how they lie (`relations`: mirrored pairs, what is on the ground), or give a second photo of the same points.");
    if (placed.length === marked.length && said === 0 && onOneLine(placed)) refuse("POINTS_ON_A_LINE", "The points lie on one line, which any camera can be turned about. Add points away from it.");
}

function onOneLine(points: readonly (readonly [number, number, number])[]): boolean {
    const from = (a: readonly number[], b: readonly number[]) => [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const far = points.map((p) => from(points[0], p)).reduce((a, b) => (Math.hypot(...b) > Math.hypot(...a) ? b : a));
    const length = Math.hypot(...far);
    return points.every((p) => {
        const d = from(points[0], p);
        return Math.hypot(far[1] * d[2] - far[2] * d[1], far[2] * d[0] - far[0] * d[2], far[0] * d[1] - far[1] * d[0]) <= 0.01 * length * length;
    });
}
