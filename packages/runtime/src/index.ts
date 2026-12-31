// @motionscript/runtime: what every platform runs the same way. The frame loop that draws a still and every export
// frame, the export geometry and default bitrates, the audio mixer graph, the split-export scheduler and the dynamic
// node transform. Nothing here touches a DOM, a GPU or a file: each platform (`@motionscript/browser`,
// `@motionscript/server`) passes in its render context, sink, audio context and byte source.

export {
    drawFrameAt, renderTimeline, collectAudio, NothingToDrawError, NoopAudioSink,
    type DrawFrameParams, type DrawnFrame, type LiveFrame, type RenderTimelineParams, type FrameRenderContext,
    type VideoFrameSink, type AudioMixer, type ScheduledAudioRequest, type ScreenshotFormat, type FrameSpec,
} from "./frame-loop";

export {
    exportGeometry, exportSupersample, evenUp, fittedSupersample, motionGraphicsBitrate, exportBitrate,
    MAX_RENDER_AXIS, DEFAULT_SUPERSAMPLE, DEFAULT_AUDIO_BITRATE, DEFAULT_KEY_FRAME_INTERVAL,
    type ExportQuality, type ExportVideoCodec,
} from "./export-geometry";

export { stillFrameSpec, type FrameRef } from "./still-frame";

// Mixes a timeline's audio without rendering a frame: the other half of a split export (AAC cannot be concatenated across pieces).
export { mixTimelineAudio, type MixTimelineAudioParams, type MeasuringRenderer } from "./mix-timeline-audio";
export { mixAudio, encodeWav, DEFAULT_SAMPLE_RATE, type MixAudioOptions, type AudioPlatform } from "./audio/mixer";
// The graph pieces the mixer and a platform's live audio device share, so the two build the same chains.
export { AudioBusGraph } from "./audio/bus-graph";
export { applyLoop, wrapIntoRegion } from "./audio/loop-region";
export {
    applySpeedToPlaybackRate, applyTransitions, buildAudioEffectGraph, buildLevel, playbackOf, sourceOffsetOf,
} from "./audio/effect-graph";

// One export across several lanes: chunks admitted while they add throughput, retried once elsewhere on failure.
export { planChunks, type ExportChunk } from "./parallel/plan";
export { LaneGovernor, type GovernorOptions, type FrameSample } from "./parallel/governor";
export { runLanes } from "./parallel/run-lanes";
export type { ExportLane, LaneReport, LaneSession, SegmentSpec } from "./parallel/lane";

export { DYNAMIC_NODE_TRANSFORM, dynamicNodeConfig } from "./dynamic-nodes";
export {
    BUNDLED_MARK, NODE_ASSET_EXTENSIONS, NODE_ENTRY, NODE_SOURCE_EXTENSIONS, SHARED_DIR, blankComments, bundleNodeFiles, componentKeyOf, nodeExportOf, resolveNodeImport, sharedImport,
    type NodeBundler, type NodeExport, type SharedCode,
} from "./node-bundle";

// A 3D stage of a live frame drawn again from any side, and the pictures a model is judged by: a review sheet, and a comparison with a photo.
export { componentStageDocument, openStage3D, type OpenStage3D, type Stage3D, type StageHost3D, type StagePicture3D, type StageRender3D } from "./stage3d/stage";
export { Stage3DError } from "./stage3d/error";
export { reviewStage3D, type StageReview3D, type StageReviewOptions3D } from "./stage3d/review";
export { checkCompareOptions3D, compareStage3D, type StageCompareOptions3D, type StageComparison3D, type StageMask3D, type StagePhoto3D, type StagePhotoComparison3D } from "./stage3d/compare";
export { colourGlb } from "./photo-wrap/glb";
export { stageBrightness3D, wrapStage3D, type StageBrightness3D, type StageBrightnessOptions3D, type StageWrap3D, type StageWrapOptions3D } from "./stage3d/wrap";
export { formOfPhotos3D, type PhotoForm3D, type PhotoFormOptions3D } from "./stage3d/form";
export type { CameraMove3D } from "./stage3d/camera-fit";
export type { PartDifference3D, WholeDifference3D } from "./stage3d/part-differences";
export { type StageHidden3D } from "./stage3d/mask-geometry";
export { cutOut, type CutOut, type CutOutOptions, type Outline3D } from "./stage3d/cut-out";
export { closeUp, closeUps, type CloseUp, type CloseUpOptions, type NamedRegion3D } from "./stage3d/close-up";
export type { Region3D } from "./stage3d/photo-view";
export { describePhotos3D, givenCamera3D, photoMarks3D, solveStagePhotos3D, type GivenCamera3D, type PictureSize3D, type StagePhotoEntry3D, type StagePhotoOptions3D, type StagePhotoSolution3D } from "./stage3d/camera";
export type { StageSubjectOptions3D } from "./stage3d/subject";
export { composeSheet, resizePicture, type SheetCell } from "./stage3d/sheet";
