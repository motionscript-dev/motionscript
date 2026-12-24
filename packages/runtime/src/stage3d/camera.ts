import { matchCamera, stageCamera3D, type CameraData3D, type CameraMatch, type CameraMatchPoint } from "@motionscript/core";
import { Stage3DError } from "./error";
import { round } from "./subject";

export interface PictureSize3D {
    width: number;
    height: number;
}

/** The camera a picture was taken from, and the picture's size, which the pixels were read in. */
export type StageCameraMatch3D = { size: PictureSize3D } & CameraMatch;

/** A camera as someone wrote it down, and the size of the picture it was matched to, when it says. */
export interface GivenCamera3D {
    camera: CameraData3D;
    size: PictureSize3D | null;
}

const PAIRS = '{ "size": [1600, 1200], "points": [{ "name": "door top left", "pixel": [412, 288], "at": [-1.2, 2.1, 0] }, …] }';

/** The camera a picture was taken from, by `points` marked in it: `pixel` from its top left, `at` in the 3D stage's units. */
export function matchStageCamera3D(points: unknown, size: PictureSize3D, options: { fov?: number; level?: boolean } = {}): StageCameraMatch3D {
    const pairs = pointsOf(points);
    try {
        return { size, ...matchCamera(pairs, { ...size, ...options }) };
    } catch (error) {
        const { name, message, code } = error as { name?: string; message: string; code: string };
        throw name === "CameraMatchError" ? new Stage3DError(message, code) : error;
    }
}

export function describeCameraMatch3D(match: StageCameraMatch3D): string[] {
    const xyz = (v: { x: number; y: number; z: number }) => `${round(v.x)}, ${round(v.y)}, ${round(v.z)}`;
    const { stage } = match;
    return [
        `position ${xyz(match.position)}`,
        `target   ${xyz(match.target)}`,
        `roll ${round(match.roll, 2)}°, fov ${round(match.fov, 2)}°`,
        `As a 3D stage's props (which have no roll): orbit ${round(stage.orbit, 2)}, elevation ${round(stage.elevation, 2)}, distance ${round(stage.distance)}, target [${xyz(stage.target)}], fov ${round(stage.fov, 2)}`,
        `Error ${round(match.error.mean, 1)} px on average, ${round(match.error.max, 1)} px at worst:`,
        ...match.points.map((p, i) => `  ${p.name ?? `point ${i + 1}`}: ${p.error === null ? "behind the camera" : `${round(p.error, 1)} px`}${p.suspect ? "  <- does not fit" : ""}`),
        ...match.warnings.map((w) => `warning: ${w}`),
    ];
}

/** A camera from JSON: what {@link matchStageCamera3D} answers, an engine camera (it has a `type`), or a 3D stage's props (`orbit`, `elevation`, `distance`, `target`, and `lens` or `fov`). */
export function givenCamera3D(json: Record<string, unknown>): GivenCamera3D {
    const given = json.size as Partial<PictureSize3D> | undefined;
    const size = given?.width && given.height ? { width: given.width, height: given.height } : null;
    const from = (json.camera ?? json) as Record<string, unknown>;
    if (from.type === undefined && (typeof from.distance === "number" || typeof from.orbit === "number")) {
        return { size, camera: stageCamera3D({ orbit: 35, elevation: 20, distance: 8, ...from } as Parameters<typeof stageCamera3D>[0]) };
    }
    const vector = (v: unknown) => typeof v === "object" && v !== null;
    if (vector(from.position) || vector(from.target) || typeof from.orbit === "number" || typeof from.distance === "number") return { size, camera: { type: "perspective", ...from } as CameraData3D };
    throw new Stage3DError("That is no camera.", "INVALID_CAMERA", 'Give a camera matched to the picture, or a 3D stage\'s props: { "orbit": 60, "elevation": 20, "distance": 12, "target": [0, 1, 0], "lens": 50 }.');
}

function pointsOf(value: unknown): CameraMatchPoint[] {
    if (!Array.isArray(value)) throw new Stage3DError("There is no `points` list.", "INVALID_POINT", PAIRS);
    return value.map((entry: Record<string, unknown>, i) => {
        const pixel = numbers(entry?.pixel, 2), at = numbers(entry?.at, 3);
        if (!pixel || !at) throw new Stage3DError(`points[${i}] needs \`pixel\` (two numbers) and \`at\` (three numbers).`, "INVALID_POINT", PAIRS);
        return { ...(typeof entry.name === "string" && { name: entry.name }), pixel: [pixel[0], pixel[1]], at: [at[0], at[1], at[2]] };
    });
}

/** `[1, 2]` or `{ x: 1, y: 2 }`. */
function numbers(value: unknown, count: number): number[] | null {
    const list = Array.isArray(value) ? value : value && typeof value === "object" ? ["x", "y", "z"].slice(0, count).map((k) => (value as Record<string, unknown>)[k]) : [];
    return list.length === count && list.every((n) => typeof n === "number" && Number.isFinite(n)) ? list as number[] : null;
}
