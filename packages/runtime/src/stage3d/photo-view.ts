import { fieldOfView3D, lookAtRotation4, resolveCameraPlacement, transformMatrix4, type CameraData3D, type Matrix4, type Vector3 } from "@motionscript/core";
import type { GivenCamera3D, PictureSize3D } from "./camera";
import { blank, resizePicture } from "./sheet";
import type { Stage3D, StagePicture3D, StageRender3D } from "./stage";

/** Part of a photo, in its pixels. */
export interface Region3D {
    x: number;
    y: number;
    width: number;
    height: number;
}

export type Triple = readonly [number, number, number];

/** A photo's camera with its axes worked out, and the picture it draws around the photo. */
export interface PhotoView {
    camera: CameraData3D;
    /** What the camera draws, in the photo's pixels, and where in it the photo is. */
    frame: Region3D;
    eye: Triple;
    right: Triple;
    up: Triple;
    forward: Triple;
    /** The photo's pixels a unit covers at `depth` before the lens. */
    perUnit(depth: number): number;
}

export const dot = (a: Triple, b: Triple) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const along = (from: Triple, by: Triple, far: number): Triple => [from[0] + by[0] * far, from[1] + by[1] * far, from[2] + by[2] * far];

export function viewOf({ camera, frame }: Pick<GivenCamera3D, "camera" | "frame">, photo: PictureSize3D): PhotoView {
    const { position, lookAt } = resolveCameraPlacement(camera);
    const turn: Matrix4 = lookAt ? lookAtRotation4(position, lookAt) : transformMatrix4({ quaternion: camera.quaternion, rotation: camera.rotation }, null);
    const axis = (c: number): Triple => [turn[c * 4], turn[c * 4 + 1], turn[c * 4 + 2]];
    const back = axis(2), whole = frame ?? { x: 0, y: 0, width: photo.width, height: photo.height };
    const flat = camera.type === "orthographic" ? whole.height / (camera.frustumHeight ?? 10) : null;
    const focal = flat ?? whole.height / 2 / Math.tan((fieldOfView3D(camera as Parameters<typeof fieldOfView3D>[0], whole.width / whole.height) * Math.PI) / 360);
    return {
        camera, frame: whole, eye: [position.x, position.y, position.z], right: axis(0), up: axis(1), forward: [-back[0], -back[1], -back[2]],
        perUnit: (depth) => (flat === null ? focal / Math.max(depth, 1e-6) : flat),
    };
}

/** Where in the photo `p` is seen, and how deep; `null` behind the lens. */
export function seenIn({ frame, eye, right, up, forward, perUnit }: PhotoView, p: Vector3): { x: number; y: number; depth: number } | null {
    const d: Triple = [p.x - eye[0], p.y - eye[1], p.z - eye[2]], depth = dot(d, forward);
    if (depth <= 0) return null;
    const k = perUnit(depth);
    return { x: frame.width / 2 - frame.x + dot(d, right) * k, y: frame.height / 2 - frame.y - dot(d, up) * k, depth };
}

/** The place `depth` before the lens that the photo has at `x`, `y`. */
export function placeAt({ frame, eye, right, up, forward, perUnit }: PhotoView, x: number, y: number, depth: number): Vector3 {
    const k = perUnit(depth);
    const at = along(along(along(eye, forward, depth), right, (x + frame.x - frame.width / 2) / k), up, (frame.height / 2 - y - frame.y) / k);
    return { x: at[0], y: at[1], z: at[2] };
}

/** The largest picture drawn for one region of it. */
const LARGEST = 4096;

/** What `view` sees in `region` of the photo, at `size`. `exact` keeps every colour as it was drawn. */
export async function drawRegion(stage: Stage3D, { camera, frame }: PhotoView, region: Region3D, size: PictureSize3D, { exact, ...render }: Omit<StageRender3D, "camera" | "width" | "height"> & { exact?: boolean }): Promise<StagePicture3D> {
    const wanted = size.width / region.width, scale = Math.min(wanted, LARGEST / Math.max(frame.width, frame.height));
    const width = Math.max(1, Math.round(frame.width * scale)), height = Math.max(1, Math.round(frame.height * scale));
    const whole = await stage.render({ ...render, camera, width, height, ...(exact && { antialias: false }) });
    const same = { x: Math.round((region.x + frame.x) * scale), y: Math.round((region.y + frame.y) * scale), width: Math.max(1, Math.round(region.width * scale)), height: Math.max(1, Math.round(region.height * scale)) };
    const cut = cutPicture(whole, same);
    if (cut.width === size.width && cut.height === size.height) return cut;
    return exact ? nearest(cut, size) : resizePicture(cut, size.width, size.height);
}

/** Part of a picture; what reaches past it is see-through. */
export function cutPicture(from: StagePicture3D, { x, y, width, height }: Region3D): StagePicture3D {
    if (x === 0 && y === 0 && width === from.width && height === from.height) return from;
    const out = blank(width, height, [0, 0, 0]);
    out.data.fill(0);
    const left = Math.max(0, -x), right = Math.min(width, from.width - x);
    for (let row = Math.max(0, -y); row < Math.min(height, from.height - y) && right > left; row++) {
        const start = ((row + y) * from.width + left + x) * 4;
        out.data.set(from.data.subarray(start, start + (right - left) * 4), (row * width + left) * 4);
    }
    return out;
}

function nearest(from: StagePicture3D, { width, height }: PictureSize3D): StagePicture3D {
    const out = blank(width, height, [0, 0, 0]);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const at = (Math.floor(((y + 0.5) * from.height) / height) * from.width + Math.floor(((x + 0.5) * from.width) / width)) * 4;
            for (let c = 0; c < 4; c++) out.data[(y * width + x) * 4 + c] = from.data[at + c];
        }
    }
    return out;
}
