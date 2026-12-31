import { withClusters } from '@motionscript/renderer';
import { meshClusters3D } from '@motionscript/renderer-native';

/**
 * A model file (`.glb`) with what its large meshes are drawn by saved in it, so that a render finds it there instead of
 * making it, as `@motionscript/browser`'s does: the same bytes from both. Gives back `file` where there is nothing to save.
 */
export function prepareModel3D(file: Uint8Array): Promise<Uint8Array> {
    return withClusters(file, meshClusters3D);
}
