import type { Type } from "@/components/factory/api";
import { Types } from "@/components/factory/types";
import { optionalNumber } from "@/components/modules/three-entries";
import { fieldOfView3D, lensOf3D, resolveCameraPlacement, type CameraData3D } from "@/render3d/camera";
import { nodePlace3D } from "@/render3d/place3d";
import type { Scene3D } from "@/render3d/scene3d";
import { resolveVector3, type Vector3, type Vector3Input } from "@/render3d/vector3";

/** The entries of a 3D stage's camera that are its lens's: how wide open it is, and what is sharp. */

/** What a stage's camera is focused on: a distance in metres, a point, or the id of a node on the stage. */
export type StageFocus3D = number | Vector3Input | string;

/** A focus moving from one thing to another: only a tween's value, never written. */
interface FocusPull3D {
    type: "pull";
    from: FocusValue3D;
    to: FocusValue3D;
    amount: number;
}

export type FocusValue3D = number | Vector3 | string | FocusPull3D | undefined;

const isPull = (value: unknown): value is FocusPull3D => typeof value === "object" && value !== null && (value as { type?: unknown }).type === "pull";

function resolveFocus(value: StageFocus3D | FocusPull3D | undefined): FocusValue3D {
    return value === undefined || value === null || typeof value === "number" || typeof value === "string" || isPull(value) ? value ?? undefined : resolveVector3(value);
}

const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** The `focus` entry: what the camera looks at while unset. */
export function focusEntry(): Type<StageFocus3D | undefined, FocusValue3D> {
    return Types.custom<StageFocus3D | undefined, FocusValue3D>(undefined, {
        resolve: resolveFocus as never,
        lerp: (from, to, t) => {
            if (t <= 0) return from;
            if (t >= 1) return to;
            if (typeof from === "number" && typeof to === "number") return mix(from, to, t);
            // A pull cut off by another goes on from whichever end it was nearer to.
            const settled = (v: FocusValue3D): FocusValue3D => (isPull(v) ? (v.amount < 0.5 ? v.from : v.to) : v);
            return { type: "pull", from: settled(from), to: settled(to), amount: t };
        },
        // What an editor can offer: the distance. A document also writes a point or an id.
        kind: "number",
    });
}

/** The `fStop` entry: sharp everywhere while unset. It opens and closes as light sees it, by one over the number. */
export function fStopEntry(): Type<number | undefined> {
    return optionalNumber({ min: 0.5, max: 32, step: 0.1, lerp: openedBy });
}

const wide = (n: number | undefined) => (n === undefined || !(n > 0) ? 0 : 1 / n);

function openedBy(from: number | undefined, to: number | undefined, t: number): number | undefined {
    if (t <= 0) return from;
    if (t >= 1) return to;
    const open = mix(wide(from), wide(to), t);
    return open > 0 ? 1 / open : undefined;
}

type Lens = { readonly lens?: number; readonly fov?: number; readonly fStop?: number };
type LensFrame = { lens?: number; fov?: number; fStop?: number };

/** The lens on its way from what it is to `to`. How much is seen is said by one of `lens` and `fov`, so a move to the other starts from what that one would have said. */
export function lensToFrame(from: Lens & { readonly lens: number; readonly sensor: number }, to: Lens, aspect: number, t: number): LensFrame {
    const out: LensFrame = {};
    const fov = from.fov ?? undefined;
    if (to.fov !== undefined) out.fov = mix(fieldOfView3D({ ...from, fov }, aspect), to.fov, t);
    else if (to.lens !== undefined) {
        out.lens = mix(fov === undefined ? from.lens : lensOf3D(fov, from.sensor, aspect), to.lens, t);
        // As a document unsets a prop: a frame skips one it says nothing of.
        if (fov !== undefined) out.fov = null as never;
    }
    if (to.fStop !== undefined) out.fStop = openedBy(from.fStop, to.fStop, t);
    return out;
}

/** How far in front of `camera` what `focus` names is; undefined is what the camera looks at. */
export function focusDistance3D(scene: Scene3D, camera: CameraData3D, focus: FocusValue3D): number | undefined {
    if (focus === undefined || typeof focus === "number") return focus;
    if (isPull(focus)) {
        const at = (end: FocusValue3D) => focusDistance3D(scene, camera, end) ?? distanceTo(camera, resolveCameraPlacement(camera).lookAt);
        const [from, to] = [at(focus.from), at(focus.to)];
        return from === undefined || to === undefined ? to : mix(from, to, focus.amount);
    }
    return distanceTo(camera, typeof focus === "string" ? placeOf(scene, focus) ?? undefined : focus);
}

/** Where node `id` is, or was when it was last there. */
function placeOf(scene: Scene3D, id: string): Vector3 | null {
    const here = nodePlace3D(scene, id);
    if (here) return here;
    const last = scene.lastWith(id);
    return last && nodePlace3D(last, id);
}

/** The nearest a lens focuses, as a part of how far off what the camera looks at is: what comes closer, or passes the camera, blurs. */
const NEAREST = 1 / 20;

function distanceTo(camera: CameraData3D, point: Vector3 | undefined): number | undefined {
    const { position, lookAt } = resolveCameraPlacement(camera);
    if (!point || !lookAt) return undefined;
    const way = { x: lookAt.x - position.x, y: lookAt.y - position.y, z: lookAt.z - position.z };
    const length = Math.hypot(way.x, way.y, way.z);
    if (!(length > 0)) return undefined;
    const depth = ((point.x - position.x) * way.x + (point.y - position.y) * way.y + (point.z - position.z) * way.z) / length;
    return Math.max(depth, length * NEAREST);
}

