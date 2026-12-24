import type { FrameSpec } from '@motionscript/core';
import { modelInfo3D, sceneGlb, solidMesh, type GlbFile, type HostRenderContext, type WgpuStorageAdapter } from '@motionscript/renderer';
import { encodePng, measureUvs, unpremultiply } from '@motionscript/renderer-native';
import { openStage3D, type LiveFrame, type Stage3D, type StagePicture3D } from '@motionscript/runtime';

export interface ServerStage3DOptions {
    /** The document the stage is in: the object, or its JSON text. Defaults to the entry's `default` project. */
    document?: unknown;
    /** A 3D node type to stand on a stage of its own at its defaults, instead of a stage of the document's (whose theme it still takes). */
    component?: string;
    /** The id of the 3D stage. Needed only when the frame draws several. */
    stage?: string;
    /** Default `'last'`. */
    frame?: number | 'first' | 'last';
}

/** A {@link Stage3D} that can be written as a file for another 3D program. */
export interface ServerStage3D extends Stage3D {
    /**
     * Its meshes as a GLB file: solids and raw geometry, each named part with a material of its own and its pictures.
     * `left` says what the format has no word for: model files, lines, sprites and particles, and of a material its
     * layers, mirror, noise, relief, projected pictures, gradients and shaders.
     */
    glb(options?: { omit?: readonly number[] }): GlbFile;
}

const GLB_PICTURES = {
    png: ({ data, width, height }: StagePicture3D) => encodePng(data, width, height),
    measure: measureUvs,
};

/** `wanted` of a live frame, drawn on `context`. */
export function openStage(live: LiveFrame, context: HostRenderContext, storage: WgpuStorageAdapter, wanted: string | undefined): ServerStage3D {
    let size = { width: 0, height: 0 };
    const { stage, scene, own, themed } = openStage3D(live, {
        setSize: (to) => { size = to; context.setSize(to); },
        read: async () => ({ ...size, data: unpremultiply(await context.readPixels()) }),
        model: (src) => modelInfo3D(src, storage),
        solid: (solid) => solidMesh(solid, storage)?.position,
    }, wanted);
    return Object.assign(stage, {
        glb: ({ omit = [] }: { omit?: readonly number[] } = {}) => themed(() => sceneGlb(scene, storage, { omit: new Set([...omit, ...own]), pictures: GLB_PICTURES })),
    });
}

export function frameSpecOf(frame: number | 'first' | 'last'): FrameSpec {
    return typeof frame === 'number' ? { kind: 'frame', frame } : { kind: frame };
}
