import { modelInfo3D, solidMesh, type WgpuStorageAdapter } from "@motionscript/renderer";
import { componentStageDocument, openStage3D, type Stage3D } from "@motionscript/runtime";
import type { Registry } from "@motionscript/core";
import type { RenderStillOptions, StillRenderer, StillSource } from "./still";

export interface WithStage3DOptions extends Pick<RenderStillOptions, "frame" | "time" | "onIssue"> {
    /** The id of the 3D stage. Needed only when the frame draws several. */
    stage?: string;
}

/**
 * One 3D stage of a frame, measured and ready to be drawn again from any camera and in any look ({@link Stage3D.render}),
 * for judging a model's shape. It lives while `work` runs, on `renderer`'s own surface, which has to be drawn again
 * afterwards. `source` may also name a component, stood on a stage of its own at its defaults.
 *
 *     const { sheet } = await withStage3D(renderer, project, { frame: 0 }, (stage) => reviewStage3D(stage));
 */
export async function withStage3D<T>(
    renderer: StillRenderer,
    source: StillSource | { component: string; registry: Registry; theme?: unknown },
    { stage: wanted, frame = "last", ...options }: WithStage3DOptions,
    work: (stage: Stage3D) => Promise<T>,
): Promise<T> {
    const document = "component" in source ? componentStageDocument(source.registry, source.component, source.theme) as StillSource : source;
    let result: { value: T } | null = null;
    await renderer.inspect(document, { ...options, frame }, async (live, surface) => {
        const storage = surface.storage as WgpuStorageAdapter;
        const { stage } = openStage3D(live, {
            setSize: (size) => surface.setSize(size),
            read: () => {
                const canvas = surface.read();
                const { width, height } = canvas;
                const { data } = canvas.getContext("2d")!.getImageData(0, 0, width, height);
                return { width, height, data: new Uint8Array(data.buffer) };
            },
            model: (src) => modelInfo3D(src, storage),
            solid: (solid) => solidMesh(solid, storage)?.position,
        }, wanted);
        result = { value: await work(stage) };
    });
    return result!.value;
}
