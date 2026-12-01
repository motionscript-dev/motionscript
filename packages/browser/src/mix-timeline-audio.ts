import { mixTimelineAudio, type MixTimelineAudioParams } from "@motionscript/runtime";
import { webAudioPlatform } from "./audio/mixer";
import { loadRenderer, type RendererWasmOption } from "./renderer";

/** `@motionscript/runtime`'s `mixTimelineAudio` in the page: the WASM renderer, without a GPU, to shape text for discovery, and Web Audio to mix. */
export async function mixTimelineAudioInPage(
    params: Omit<MixTimelineAudioParams, "renderer" | "mix"> & RendererWasmOption,
): Promise<AudioBuffer | null> {
    const renderer = await loadRenderer(params, { gpu: false });
    return mixTimelineAudio({ ...params, renderer, mix: webAudioPlatform });
}
