import type { PhotoInput3D, PhotoSolution3D } from "./types";

/** Tilts below this many degrees are what marks by eye leave anyway. */
const TILTED = 1.5;
/** How much farther off the marks may be with the cameras held level for that to fit as well: a share, and pixels. */
const AS_WELL = { share: 1.1, more: 0.2 };

/** The spots said to be on the ground, where there are enough of them to say which way is up. */
export function groundNames({ relations = [] }: PhotoInput3D): string[] {
    const names = [...new Set(relations.flatMap((relation) => ("ground" in relation ? relation.ground : [])))];
    return names.length > 2 ? names : [];
}

/** The same with the cameras held level, and only one spot on the ground. */
export function heldLevel(input: PhotoInput3D): PhotoInput3D {
    const [first] = groundNames(input);
    return { ...input, level: true, relations: [...(input.relations ?? []).filter((relation) => !("ground" in relation)), { ground: [first] }] };
}

/** What to say where a ground that is not even tilts all cameras: `level` is the answer to {@link heldLevel}. */
export function unevenGround(names: readonly string[], answer: PhotoSolution3D, level: PhotoSolution3D): string | null {
    const tilt = Math.max(...answer.cameras.map(({ roll, stage }, k) => Math.hypot(roll, stage.elevation - level.cameras[k].stage.elevation)));
    if (tilt < TILTED || level.error.mean > answer.error.mean * AS_WELL.share + AS_WELL.more) return null;
    const spots = names.map((name) => level.points.find((point) => point.name === name)!.at);
    const apart = Math.max(...spots.map(({ y }) => y)) - Math.min(...spots.map(({ y }) => y));
    const over = Math.max(...spots.flatMap((a) => spots.map((b) => Math.hypot(a.x - b.x, a.z - b.z))));
    const short = (n: number) => String(Number(n.toPrecision(2)));
    return `The ${names.length} spots said to be on the ground tilt the cameras by up to ${tilt.toFixed(1)}°. Held level the cameras fit the marks as well, and then those spots are up to ${short(apart)} apart in height, over ${short(over)}. If the ground is not even there, or the cameras were held straight, leave only "${names[0]}" under \`ground\` and solve \`level\` (\`--level\`).`;
}
