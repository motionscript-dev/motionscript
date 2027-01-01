// What a storage hands the recorder to draw.

import type { EnvironmentData3D } from "@motionscript/core";
import type { RgbaImage, Panorama } from "../doc";
import type { ModelFile } from "../r3d/gltf";
import type { SolidStore } from "../r3d/solid-store";

// An image's version is its bitmap's: what the storage hands back for a source
// can change (a video's nearest decoded frame, then the exact one; an SVG
// rasterized again at a larger size).
const frameVersions = new WeakMap<object, number>();
let nextFrameVersion = 1 << 24;
export function frameVersion(frame: object): number {
    let v = frameVersions.get(frame);
    if (v === undefined) frameVersions.set(frame, (v = nextFrameVersion++));
    return v;
}

/** Decoded video frames by source and time (a storage adapter's). */
export interface VideoFrames {
    videos: Map<string, { duration: number }>;
    /** The frame of `src` at `time` s, or null (queued for warmPendingDecodes). */
    videoFrame(src: string, time: number): ImageBitmap | RgbaImage | null;
    /** A draw of image `src` `edge` device px along its long side. */
    wantImageEdge?(src: string, edge: number): void;
    /** A render starts: frames earlier ones asked for are no longer wanted. */
    beginPass?(): void;
    /** A 3D environment's panorama, once its files are loaded. */
    panorama?(environment: EnvironmentData3D): Panorama | null;
    /** A model file, once it is loaded. */
    model?(src: string): ModelFile | null;
    /** The meshes of solids that are more than a plain shape. */
    readonly solids?: SolidStore;
    /** A draw found no image `src`. */
    lacksImage?(src: string): void;
}
