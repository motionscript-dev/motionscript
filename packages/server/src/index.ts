// @motionscript/server: render Motion Script projects from Node, in this process, on the native renderer
// (`@motionscript/renderer-native`) through the same storage, adapter, backend and frame loop a page runs, so a server
// export and a user's preview are the same code. Video is encoded by the host's ffmpeg.
//
//     const engine = createServerEngine({ projectRoot: './my-project' });
//     const still = await engine.renderImage({ document, frame: 'last' });
//     const video = await engine.renderVideo({ document });
//
// The entry is a **file** (a module such as `src/project.ts` exporting the `nodes` and `shaders` its documents name, and
// optionally a default project): node types are classes, which do not survive a process boundary, so the entry is
// bundled and imported. Documents are data and arrive per request.

export { MotionScriptServerEngine, createServerEngine } from './server-engine.js';
export type {
    ServerEngineOptions, ServerImageOptions, ServerImagesOptions, ServerImage, ServerVideoOptions, ServerAudioOptions, ServerVideoEncoder, ServerNodeType,
    ServerTimeline, ServerLayoutOptions, ServerLayoutFrame, ServerAsset, ServerLayoutBox, ServerLayoutText, ServerPixelBounds,
} from './server-engine.js';
// Raw RGBA to PNG, for a host composing frames into one picture (a contact sheet) without a decoder of its own.
export { encodeJpeg, encodePng } from '@motionscript/renderer-native';
// And back: a PNG, JPEG, WebP or GIF as premultiplied pixels, turned as its EXIF says, and those pixels resized.
export { decodeImage, unpremultiply } from '@motionscript/renderer-native';
export type { GlbFile } from '@motionscript/renderer';
export { prepareModel3D } from './native/model.js';
export type { ServerStage3D, ServerStage3DOptions } from './native/stage3d.js';
export type { StagePicture3D, StageRender3D } from '@motionscript/runtime';
export { probeEnvironment, type EnvironmentCheck, type EnvironmentCheckId, type EnvironmentReport, type ProbeOptions } from './doctor.js';
export type { ProjectModule } from './native/entry.js';
// One script from a component's folder, for `registerNode`: the same bundle a page's host makes.
export { bundleNodeFiles, componentKeyOf, NODE_ASSET_EXTENSIONS, NODE_ENTRY, NODE_SOURCE_EXTENSIONS, SHARED_DIR, type NodeBundler, type SharedCode } from '@motionscript/runtime';

export {
    EngineError,
    isEngineError,
    type EngineErrorCode,
} from './errors.js';

export {
    parseFrameSelector,
    toFrameSpec,
    type FrameSelector,
    type FrameSpec,
    type ParsedFrame,
} from './frame.js';

// Option parsers, for a service validating a request body at the edge: each
// throws INVALID_OPTION naming the value it refused. The engine itself does not
// call them.
export {
    parseBitrate,
    parseCodec,
    parseConcurrency,
    parseImageFormat,
    parseScale,
    parseSupersample,
    parseTimeout,
    type ResolvedImageFormat,
    type VideoCodec,
    type ImageFormat,
} from './validate.js';
