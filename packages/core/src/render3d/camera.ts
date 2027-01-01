import { fitting3D, misfit3D, numberFit, POINT, shown3D, type Fit3D, type Fits3D } from "./fits3d";
import { applyMatrix4, lookAtRotation4, multiply4, transformMatrix4, translation4, type Matrix4 } from "./matrix4";
import type { Transform3D } from "./transform";
import { resolveVector3, type Vector3, type Vector3Input } from "./vector3";

/**
 * What every camera has. Placement has two non-redundant halves: {@link Transform3D} `position` + `lookAt` suits a
 * shot pinned to something (and a camera in a moving rig); the polar half ({@link target}, {@link orbit},
 * {@link elevation}, {@link distance}) suits a shot *about* the subject and animates cleanly, where `position` would
 * need sines composed by hand every frame. Setting any polar field derives `position` and `lookAt`, so the halves
 * are never in force at once. See {@link resolveCameraPlacement}.
 */
export interface CameraCommon3D extends Transform3D {
    /** The point the camera looks at, and orbits around. Default origin. */
    target?: Vector3Input;
    /** Azimuth around {@link target}, in **degrees**. 0 looks down −Z; a stage's own `orbit` counts from +X. */
    orbit?: number;
    /** Angle above the horizon, in **degrees**. Clamped just short of vertical. */
    elevation?: number;
    distance?: number;

    /** Near and far clip planes, derived from the scene's bounds when omitted (right far more often than any constant: too near a `far` clips the scene's back, too far a `near` clips its front; a tiny `near` costs depth precision only on standard-Z renderers). */
    near?: number;
    far?: number;
}

/** What a lens and the sensor behind it do to a picture. */
export interface Lens3D {
    /** Focal length in **millimetres**: 24 is wide, 50 (the default) as an eye sees, 85 for a face, 135 flat and close. */
    lens?: number;
    /** The width of the sensor in **millimetres**, two thirds as high: 36 (the default) is a full frame camera, 24 film. The picture is the largest part of it that has the picture's shape, and the camera is turned on its side for a tall one. */
    sensor?: number;
    /** Vertical field of view in **degrees**, the other way to say how much is seen. It wins over {@link lens}; giving both is an issue. */
    fov?: number;
    /** The aperture, as on a lens: 1.4 blurs all but the subject, 2.8 much of the background, 16 hardly anything. Unset, everything is sharp. A unit is a metre, so small things close by blur the most, as they do in a photograph. */
    fStop?: number;
    /** What is sharp: a distance from the camera, or a point. Default what the camera looks at. */
    focus?: number | Vector3Input;
}

const DEGREES = numberFit({}, "degrees");
const FOCUS: Fit3D = { takes: (v) => (typeof v === "number" ? v > 0 && Number.isFinite(v) : POINT.takes(v)), says: "a distance in metres, above 0, or a point, [x, y, z]" };

/** What a camera is told, on a stage or by a component. */
export const CAMERA_FITS = {
    orbit: DEGREES,
    elevation: DEGREES,
    distance: numberFit({ above: 0 }, "how far off the camera is, in metres"),
    target: POINT,
    lens: numberFit({ above: 0 }, "a focal length in millimetres, 50 as an eye sees"),
    sensor: numberFit({ above: 0 }, "the sensor's width in millimetres, 36 a full frame"),
    fov: numberFit({ above: 0, below: 180 }, "degrees seen from top to bottom"),
    fStop: numberFit({ above: 0 }, "the aperture, 1.4 a lot of blur and 16 hardly any"),
    focus: FOCUS,
    frustumHeight: numberFit({ above: 0 }, "metres seen from top to bottom"),
} satisfies Fits3D;

/** `camera` without what is written wrong, which {@link cameraIssues3D} says. */
export function fitCamera3D(camera: CameraData3D): CameraData3D {
    return fitting3D(CAMERA_FITS, camera);
}

/** What is wrong with how a component's `camera` is written; each value is left out. */
export function cameraIssues3D(camera: CameraData3D): string[] {
    return Object.entries(CAMERA_FITS).flatMap(([key, fit]) => {
        const value = (camera as unknown as Record<string, unknown>)[key], wants = misfit3D(fit, value);
        return wants ? [`A camera's \`${key}\` is ${wants}, not ${shown3D(value)}. It is left out.`] : [];
    });
}

/** A perspective camera: converging rays, so distant things shrink. The default unless you need an orthographic projection's flat look. */
export interface PerspectiveCameraData3D extends CameraCommon3D, Lens3D {
    type: "perspective";
}

export const LENS_DEFAULTS = { lens: 50, sensor: 36 } as const;

/** The height in millimetres of the part of a `sensor` wide sensor that a picture `aspect` times as wide as high is on. */
export function sensorHeight3D(sensor: number, aspect: number): number {
    const [long, short] = [sensor, (sensor * 2) / 3];
    const [w, h] = aspect >= 1 ? [long, short] : [short, long];
    return Math.min(h, w / aspect);
}

/** The vertical field of view of `lens`, in **degrees**, over a picture `aspect` times as wide as high. */
export function fieldOfView3D({ lens, sensor, fov }: Lens3D, aspect: number): number {
    if (fov !== undefined) return fov;
    return (Math.atan(sensorHeight3D(sensor ?? LENS_DEFAULTS.sensor, aspect) / 2 / (lens ?? LENS_DEFAULTS.lens)) * 360) / Math.PI;
}

/** The lens that sees `fov` **degrees** from top to bottom: {@link fieldOfView3D} the other way round. */
export function lensOf3D(fov: number, sensor: number, aspect: number): number {
    return sensorHeight3D(sensor, aspect) / 2 / Math.tan((fov * Math.PI) / 360);
}

/** An orthographic camera: parallel rays, so size is independent of distance (isometric views, technical diagrams, 2.5D), and nothing out of focus. {@link frustumHeight} sets the visible world height and the width follows the aspect. */
export interface OrthographicCameraData3D extends CameraCommon3D {
    type: "orthographic";
    /** Visible world-space height; width follows the node's aspect. Default 10. */
    frustumHeight?: number;
}

/** Every camera a scene can be viewed through. Discriminated on `type`. */
export type CameraData3D = PerspectiveCameraData3D | OrthographicCameraData3D;

/** True when the camera is placed polar-ly. `target` is deliberately excluded: alone it is `lookAt` under a friendlier name and only becomes a placement once an orbit field is set; including it would discard `position` the moment a camera named a subject. */
/** What an unset polar field of an orbiting camera reads as. */
export const ORBIT_CAMERA_DEFAULTS = { orbit: 0, elevation: 0, distance: 10 } as const;

export function isOrbitCamera3D(camera: CameraData3D): boolean {
    return camera.orbit !== undefined
        || camera.elevation !== undefined
        || camera.distance !== undefined;
}

/** A camera's effective position and aim, shared by the renderer and the editor's picking geometry so they can't disagree about where the camera is. Polar fields win over `position`/`lookAt` when any is set. */
export function resolveCameraPlacement(camera: CameraData3D): {
    position: Vector3;
    lookAt: Vector3 | undefined;
} {
    const target = resolveVector3(camera.target ?? 0);

    if (!isOrbitCamera3D(camera)) {
        // `target` is the subject either way, so a position-placed camera still aims at it.
        const aim = camera.lookAt ?? camera.target;
        return {
            position: resolveVector3(camera.position ?? 0),
            lookAt: aim === undefined ? undefined : resolveVector3(aim),
        };
    }

    const distance = camera.distance ?? ORBIT_CAMERA_DEFAULTS.distance;
    const azimuth = ((camera.orbit ?? ORBIT_CAMERA_DEFAULTS.orbit) * Math.PI) / 180;
    // Just short of the pole: at ±90° the view is parallel to up and the look-at basis is undefined (the shot would snap to an arbitrary roll).
    const elevation = (clamp(camera.elevation ?? ORBIT_CAMERA_DEFAULTS.elevation, -89.9, 89.9) * Math.PI) / 180;

    const horizontal = Math.cos(elevation) * distance;

    return {
        position: {
            x: target.x + Math.sin(azimuth) * horizontal,
            y: target.y + Math.sin(elevation) * distance,
            z: target.z + Math.cos(azimuth) * horizontal,
        },
        lookAt: target,
    };
}

function clamp(value: number, low: number, high: number): number {
    return value < low ? low : value > high ? high : value;
}

/**
 * `lookAt` takes the camera branch of three's `Object3D.lookAt` (-Z at the target, where every other node aims
 * +Z), resolved against the camera's world position so a camera in an animated rig points where the author
 * said. See {@link lookAtRotation4}.
 *
 * The polar placement (`target`/`orbit`/`elevation`/`distance`) comes from {@link resolveCameraPlacement}, the
 * same call the renderer makes: two derivations of "where is the camera" could disagree, and a gizmo drawn
 * against a camera nobody renders is worse than none.
 */
/** @internal */
export function cameraMatrix4(descriptor: CameraData3D, parent: Matrix4): Matrix4 {
    const placement = resolveCameraPlacement(descriptor);

    if (placement.lookAt === undefined) {
        return multiply4(parent, transformMatrix4({ ...descriptor, position: placement.position }, parent));
    }
    const placed = applyMatrix4(parent, placement.position);
    const origin: Vector3 = { x: placed.x, y: placed.y, z: placed.z };
    return multiply4(translation4(origin), lookAtRotation4(origin, placement.lookAt));
}
