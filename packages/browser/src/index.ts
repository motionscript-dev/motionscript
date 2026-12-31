// @motionscript/browser — @motionscript/core in the browser: WebGPU surfaces
// (through @motionscript/renderer), video export, audio playback and clock,
// over the frame loop and mixer every platform shares (@motionscript/runtime).

// Lets a host answer for an asset's bytes before the adapter goes to the network (see `asset-bytes.ts`).
export { loadAssetBytes, setAssetByteSource, type AssetByteSource } from "./asset-bytes";
export {
    exportVideo,
    type ExportParams,
    type ExportProgressCallback,
    type VideoEncoderOptions,
    type AudioEncoderOptions,
} from "./exporter";
// Mixes the timeline's audio and encodes it alone, without rendering a frame.
export { exportAudio, NoAudioError, type ExportAudioParams } from "./export-audio";
export {
    EXPORT_FORMATS,
    type ExportFormat,
    type ExportFormatInfo,
    type VideoFormat,
    type AudioFormat,
} from "./formats";
// mediabunny's resolution-aware quality levels, for `ExportParams.video.bitrate` without a direct encoder dependency.
export {
    QUALITY_VERY_LOW,
    QUALITY_LOW,
    QUALITY_MEDIUM,
    QUALITY_HIGH,
    QUALITY_VERY_HIGH,
    type Quality,
} from "mediabunny";
export { exportScreenshot, type ScreenshotParams, type ScreenshotResult, type ScreenshotFormat, type FrameSpec } from "./screenshot";
// Thrown by a still and an export alike for a frame whose every track failed to build. The frame loop itself, the
// export geometry and the mixer are `@motionscript/runtime`'s, for a host that brings its own context, sink or mixer.
export { NothingToDrawError } from "@motionscript/runtime";
// Joins separately-encoded MP4s (or WebMs) without re-encoding, which is what makes parallel export worthwhile; see `concat.ts` for the two things a caller must guarantee.
export { concatVideoSegments, createSegmentJoiner, ConcatMismatchError, type ConcatOptions, type SegmentJoiner } from "./concat";
// One export across several renderers: chunks of frames on lanes the run admits
// while they add throughput, joined as they land. See `parallel/export-parallel.ts`.
export { exportVideoParallel, type ParallelExportParams } from "./parallel/export-parallel";
// Experimental: the same export rendered and encoded by a native host process, fed a stream through a host transport. See `native-export.ts`.
export { exportVideoNative, type NativeExportParams, type NativeExportTransport } from "./native-export";
export { localLane, messagePortLane, serveExportLane, type MessagePortLaneOptions } from "./parallel/lanes";
export type { ExportLane, LaneEnvironment, LaneReport, LaneSession, SegmentSpec } from "./parallel/lane";
// Single frames as a first-class capability: one long-lived renderer that repaints into a host-owned canvas (thumbnails, still previews); `exportScreenshot` is its one-shot wrapper.
export { StillRenderer, createStillRenderer } from "./still";
export type {
    StillRendererOptions,
    RenderStillOptions,
    EncodeStillOptions,
    StillSource,
    FrameRef,
} from "./still";
// A 3D stage of a still renderer's frame, drawn from any side: what the review sheet and the comparison with a photo are made on.
export { withStage3D, type WithStage3DOptions } from "./stage3d";
export {
    checkCompareOptions3D, closeUp, colourGlb, closeUps, compareStage3D, cutOut, describePhotos3D, formOfPhotos3D, givenCamera3D, photoMarks3D, reviewStage3D, solveStagePhotos3D, Stage3DError, wrapStage3D,
    type CameraMove3D, type CloseUp, type CloseUpOptions, type CutOut, type CutOutOptions, type GivenCamera3D, type NamedRegion3D, type Outline3D, type PartDifference3D, type PhotoForm3D, type PhotoFormOptions3D, type PictureSize3D, type Region3D, type Stage3D, type StageCompareOptions3D, type StageComparison3D, type StageHidden3D, type StageMask3D, type StagePhoto3D, type StagePhotoComparison3D, type StagePhotoEntry3D, type StagePhotoOptions3D, type StagePhotoSolution3D,
    type StagePicture3D, type StageRender3D, type StageReview3D, type StageReviewOptions3D, type StageWrap3D, type StageWrapOptions3D, type WholeDifference3D,
} from "@motionscript/runtime";
// For a host that imports model files: once, when a file comes in.
export { prepareModel3D } from "./model";
export { WebAudioSink as WebAudioPlayer } from "./audio/player";
// The page's audio for runtime's `mixAudio`. Also on the `@motionscript/browser/audio` subpath, which is the import to
// prefer: it reaches it without loading the renderer.
export { webAudioPlatform } from "./audio/mixer";
export { WebTicker } from "./ticker";

export { createBrowserEngine } from "./engine";
export type { BrowserEngineOptions, BrowserEncodeOptions } from "./engine";
export { WebGpuUnavailableError, type RendererWasmOption } from "./renderer";

// The renderer's host-facing surface, so a host needs no second import.
export { isWgpuSupported, onWgpuEvent, ShaderPreview, validateShader, WGSL_PRELUDE } from "@motionscript/renderer";
export type {
    WgpuEvent, ShaderDiagnostic, ShaderField, ShaderPreviewInput, ShaderReport, ShaderScope, ShaderStatus,
} from "@motionscript/renderer";
