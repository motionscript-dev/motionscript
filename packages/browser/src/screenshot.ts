import {
    DEFAULT_OUTPUT, resolveProjectDocument,
    type AssetManifest, type FrameSpec, type ProjectDocument, type Registry, type RenderIssue, type VisualDocument, type Size2D, type ThemeTokens,
} from "@motionscript/core";
import type { ScreenshotFormat } from "@motionscript/runtime";
import { wasmOf, type RendererWasmOption } from "./renderer";
import { createStillRenderer, type FrameRef } from "./still";

export type { ScreenshotFormat, FrameSpec };

export type ScreenshotParams = RendererWasmOption & {
    /** A project, or a lone still or composition as the one track of one. */
    document: ProjectDocument | VisualDocument;
    /** The vocabulary its clips compile against. Defaults to what the library ships. */
    registry?: Registry;
    /** Win over the document's own; 1920×1080 at 60 fps when neither says. */
    viewport?: Size2D;
    fps?: number;
    scale?: number;
    /** Keep what is see-through instead of putting black behind it (`"png"` and `"webp"`). */
    transparent?: boolean;
    manifest?: AssetManifest;
    /** Theme for a document that carries none of its own. */
    theme?: ThemeTokens;
    /** Which frame to capture. Defaults to the timeline's first. */
    frame?: FrameRef;
    /** Encoding format (default "png"). */
    format?: ScreenshotFormat;
    /** JPEG quality in [0,1] (ignored for png; default 0.92). */
    quality?: number;
    /** What was drawn but not as the document says, as it is found. */
    onIssue?: (issue: RenderIssue) => void;
};

export type ScreenshotResult = {
    /** The project frame that was captured, after clamping. */
    frame: number;
    totalFrames: number;
    /** Encoded image bytes. */
    bytes: Uint8Array;
};

/** Renders a single frame of a document to an image: a one-shot wrapper over {@link StillRenderer} (create, render, encode, dispose), so it takes the same path as a live preview and the video export at that frame. For repeated capture hold a {@link StillRenderer}: this builds and tears down a WebGPU surface per call. */
export async function exportScreenshot(params: ScreenshotParams): Promise<ScreenshotResult> {
    const {
        registry, scale, manifest, theme,
        frame, format = "png", quality = 0.92, transparent, onIssue,
    } = params;

    const project = resolveProjectDocument(params.document, params, DEFAULT_OUTPUT);
    if (project.tracks.length === 0) throw new Error("The project has no tracks to screenshot.");

    const renderer = await createStillRenderer({
        viewport: project.viewport, fps: project.fps, scale, manifest, theme, registry, ...wasmOf(params),
    });

    try {
        const drawn = await renderer.render(project, { frame, transparent, onIssue });
        return { ...drawn, bytes: await renderer.toBytes({ format, quality }) };
    } finally {
        renderer.dispose();
    }
}
