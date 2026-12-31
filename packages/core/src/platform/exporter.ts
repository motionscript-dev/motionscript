import { AssetManifest } from "@/assets/manifest";
import type { ProjectDocument } from "@/document/project";
import type { Registry } from "@/document/registry";
import type { FrameSpec } from "@/runtime/frame-time";
import type { FrameSampling } from "@/runtime/subframes";
import type { RenderIssue } from "@/render/render-issue";

/** Encoding settings, passed through to the platform's exporter; `unknown`-shaped because `core` has no opinion about encoders. */
export type EncodeOptions = Record<string, unknown>;

/** A run of project frames: `start` included, `end` not. */
export interface FrameRange {
    start: number;
    end: number;
}

/** What an {@link Exporter} needs to encode a timeline. */
export interface ExportVideoRequest {
    /** The project, its fps and viewport resolved — see `Session.document`. Carries its theme. */
    project: ProjectDocument;
    /** The vocabulary its clips compile against: the opening engine's. */
    registry: Registry;
    /** Resolution multiplier on the viewport. Default 1. */
    scale?: number;
    /** Keep what is see-through instead of putting black behind it: a WebM (VP9 with an alpha channel). */
    transparent?: boolean;
    manifest?: AssetManifest;
    includeAudio?: boolean;
    /** Encodes only these frames, as a file of their own starting at 0 and always silent: one segment of a split export, whose audio is mixed once over the whole timeline. */
    frames?: FrameRange;
    /** Subframes averaged into each frame: sub-pixel jitter, and with `shutter` on, motion blur. Default one sample, no shutter. */
    sampling?: FrameSampling;
    onProgress?: (progress: number) => void;
    signal?: AbortSignal;
    /** What the renderer drew but not as the document says, once per kind, feature and node. A lost GPU device fails the export with a `RenderBackendError` instead. */
    onIssue?: (issue: RenderIssue) => void;
    encode?: EncodeOptions;
}

export interface ExportStillRequest {
    project: ProjectDocument;
    registry: Registry;
    frame: FrameSpec;
    scale?: number;
    /** Keep what is see-through instead of putting black behind it: a PNG with an alpha channel. */
    transparent?: boolean;
    manifest?: AssetManifest;
    format?: "png" | "jpeg";
    quality?: number;
    /** As a video export's: a still of a moving frame then carries its motion blur. */
    sampling?: FrameSampling;
    signal?: AbortSignal;
    /** What the renderer drew but not as the document says, once per kind, feature and node. A lost GPU device fails the export with a `RenderBackendError` instead. */
    onIssue?: (issue: RenderIssue) => void;
}

export interface ExportedStill {
    bytes: Uint8Array;
    frame: number;
    totalFrames: number;
}

/** How a `Session` turns itself into bytes. A **port**: `core` declares it and a platform implements it (platform → core, like every seam here), so `Session.export()` exists in `core` without importing anything that encodes. */
export interface Exporter {
    exportVideo(request: ExportVideoRequest): Promise<Uint8Array | void>;
    exportStill(request: ExportStillRequest): Promise<ExportedStill>;
}
