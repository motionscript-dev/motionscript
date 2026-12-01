import type { AssetCatalog } from "@motionscript/core";
import { DEFAULT_SAMPLE_RATE, mixAudio, type AudioMixer, type AudioPlatform, type ScheduledAudioRequest } from "@motionscript/runtime";
import { loadAssetBytes } from "../asset-bytes";

/** The page's audio for `@motionscript/runtime`'s mixer: Web Audio's `OfflineAudioContext`, and bytes from the host's byte source before the network (`setAssetByteSource`), as every other asset read in the page. */
export const webAudioPlatform: AudioPlatform = {
    createContext: (channels, length, sampleRate) => new OfflineAudioContext(channels, length, sampleRate),
    loadBytes: loadAssetBytes,
};

/** `mixAudio` on {@link webAudioPlatform}, as the exporter's mixer seam. The sample rate is a constructor argument because {@link AudioMixer}, the seam `renderTimeline` calls through, takes exactly two parameters and a third would be silently dropped. */
export class WebAudioMixer implements AudioMixer<AudioBuffer> {
    constructor(
        private readonly sampleRate: number = DEFAULT_SAMPLE_RATE,
        private readonly catalog?: AssetCatalog,
    ) { }

    mix(requests: readonly ScheduledAudioRequest[], totalDuration: number): Promise<AudioBuffer | null> {
        return mixAudio(requests, totalDuration, { ...webAudioPlatform, sampleRate: this.sampleRate, catalog: this.catalog });
    }
}
