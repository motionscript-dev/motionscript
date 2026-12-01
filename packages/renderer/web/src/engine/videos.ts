// How the storage adapter opens a video for frame reads. The platform hands one in: the browser's demuxes with
// mediabunny and decodes with WebCodecs (`@motionscript/browser`), a server's runs ffmpeg.

import type { FrameSource } from "./video";

export interface VideoAccess {
    /** The address the source's bytes live at now (a signed one may be re-minted in a long session). */
    address(): string;
    /** The whole file, through the host's byte source. */
    bytes(url: string): Promise<Blob>;
    /** The bytes the host already holds, or `null`. */
    local?(url: string): Promise<Blob | null>;
}

export interface OpenedVideo {
    /** Seconds. */
    duration: number;
    /** Display size, px. */
    width: number;
    height: number;
    frames: FrameSource;
    dispose(): void;
}

export interface VideoOpener {
    open(src: string, access: VideoAccess): Promise<OpenedVideo>;
}
