// What a host asks of a recorded 3D scene besides a picture of it.

import type { BufferGeometry3D, Scene3D, Solid } from "@motionscript/core";
import { glbOf, type GlbFile } from "../r3d/glb";
import { assetKey, type Decoded } from "../adapter/driver";
import type { GlbHost, Pixels } from "../r3d/glb-pictures";
import type { WgpuStorageAdapter } from "./storage";

export interface SceneGlbOptions {
    /** Places in `scene.ops()` to leave out. */
    omit?: ReadonlySet<number>;
    /** Writes pictures, and measures how UVs lie. Without it the file has no pictures. */
    pictures?: Omit<GlbHost, "image">;
}

/** A solid as buffers, its named parts apart; `null` where it could not be built. Its modeler must be loaded, as it is once a frame that draws it is ready. */
export function solidMesh(solid: Solid, storage: WgpuStorageAdapter): BufferGeometry3D | null {
    return storage.solids.mesh(solid.faced(), "", []);
}

/** The scene's meshes as a GLB file, each named part with a material of its own. */
export function sceneGlb(scene: Scene3D, storage: WgpuStorageAdapter, { omit, pictures }: SceneGlbOptions = {}): GlbFile {
    const read = new Map<string, Pixels | null>();
    const image = (src: string) => {
        const key = assetKey(src);
        if (!read.has(key)) read.set(key, straight(storage.images.get(key)?.bitmap));
        return read.get(key)!;
    };
    return glbOf(scene, { omit, solid: (solid) => solidMesh(solid, storage), pictures: pictures && { ...pictures, image } });
}

/** Of a host's own decoder; a page's bitmap has no pixels to read. */
function straight(bitmap: Decoded["bitmap"] | undefined): Pixels | null {
    if (!bitmap || !("data" in bitmap)) return null;
    const { width, height } = bitmap;
    const data = Uint8Array.from(bitmap.data);
    for (let i = 0; i < data.length; i += 4) {
        const a = data[i + 3];
        if (a > 0 && a < 255) for (let c = i; c < i + 3; c++) data[c] = Math.min(255, Math.round((data[c] * 255) / a));
    }
    return { width, height, data };
}
