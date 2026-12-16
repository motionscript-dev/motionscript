import { WgpuRenderContext, type Measure } from "../adapter/context";
import type { Doc } from "../doc";
import type { WgpuStorageAdapter } from "./storage";

/**
 * Records a frame ahead of the one on screen into a doc of its own and hands it to `onDoc` (the backend's `prepare`).
 * It shares the surface's decoded images but asks its storage for nothing: no video seek, no decode, and no new pass
 * that would drop what the frame on screen is still waiting for.
 */
export class LookaheadContext extends WgpuRenderContext {
    constructor(width: number, height: number, measure: Measure, store: WgpuStorageAdapter, private readonly onDoc: (doc: Doc) => void) {
        super(width, height, measure);
        this.images = store.images;
        this.storage = {
            videos: store.videos,
            videoFrame: () => null,
            panorama: (environment) => store.panorama?.(environment) ?? null,
            model: (src) => store.model?.(src) ?? null,
        };
    }

    override execute(callback: () => void): void {
        super.execute(callback);
        this.onDoc(this.doc);
    }
}
