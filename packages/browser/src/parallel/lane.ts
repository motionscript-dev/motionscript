import type { Registry } from "@motionscript/core";
import type { ExportLane as RuntimeExportLane, SegmentSpec as RuntimeSegmentSpec } from "@motionscript/runtime";
import type { ResolvedVideoEncoding } from "../exporter";
import type { VideoFormat } from "../formats";
import type { RendererWasmOption } from "../renderer";

/** `@motionscript/runtime`'s lane types, pinned to a page's container and WebCodecs encoding. */
export type SegmentSpec = RuntimeSegmentSpec<ResolvedVideoEncoding, VideoFormat>;
export type ExportLane = RuntimeExportLane<SegmentSpec>;
export type { LaneReport, LaneSession } from "@motionscript/runtime";

/** What a realm renders with: its own registry, and where its renderer's WASM is served. */
export interface LaneEnvironment extends RendererWasmOption {
    registry?: Registry;
}
