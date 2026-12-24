// What a host asks of a recorded 3D scene besides a picture of it.

import type { BufferGeometry3D, Scene3D, Solid } from "@motionscript/core";
import { glbOf, type GlbFile } from "../r3d/glb";
import type { WgpuStorageAdapter } from "./storage";

/** A solid as buffers, its named parts apart; `null` where it could not be built. Its modeler must be loaded, as it is once a frame that draws it is ready. */
export function solidMesh(solid: Solid, storage: WgpuStorageAdapter): BufferGeometry3D | null {
    return storage.solids.mesh(solid.faced(), "", []);
}

/** The scene's meshes as a GLB file, each named part with a material of its own. */
export function sceneGlb(scene: Scene3D, storage: WgpuStorageAdapter, options: { omit?: ReadonlySet<number> } = {}): GlbFile {
    return glbOf(scene, { ...options, solid: (solid) => solidMesh(solid, storage) });
}
