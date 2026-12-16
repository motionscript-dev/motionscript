import type { AssetManifest, FrameSampling, ProjectDocument, RenderIssue, ThemeTokens } from "@motionscript/core";
import type { ExportChunk } from "./plan";

/** Everything a lane needs to render chunks of one export: plain data (it may cross a `MessagePort`), with the encoding pinned since differently encoded segments cannot be joined. The container and encoding are the platform's. */
export interface SegmentSpec<TEncoding = unknown, TFormat extends string = string> {
    /** Its fps and viewport resolved. */
    project: ProjectDocument;
    manifest: AssetManifest;
    theme?: ThemeTokens;
    scale: number;
    supersample: number;
    sampling?: FrameSampling;
    format: TFormat;
    encoding: TEncoding;
    /** Passed through untouched to a remote lane's `resolve`, for what only its host knows. */
    host?: unknown;
}

/** A chunk's frames so far, and how its time split between drawing and waiting on the encoder. */
export interface LaneReport {
    frames: number;
    busyMs: number;
    waitMs: number;
    /** Render issues since the lane's last report. */
    issues?: RenderIssue[];
}

/** One lane, open on one export. */
export interface LaneSession {
    /** Render the chunk's frames to a complete, silent segment file. */
    render(chunk: ExportChunk, onReport: (report: LaneReport) => void, signal: AbortSignal): Promise<Uint8Array>;
    close(): void;
}

/** Something that renders chunks: this realm, or another across a port. */
export interface ExportLane<TSpec extends SegmentSpec = SegmentSpec> {
    open(spec: TSpec, signal: AbortSignal): Promise<LaneSession>;
}
