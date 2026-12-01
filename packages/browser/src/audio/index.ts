// @motionscript/browser/audio — the page's live audio device and its mixdown platform, with no renderer attached.
//
// A separate entry point from the package barrel on purpose: nothing here draws, so a host building an audio timeline
// should not load the renderer. The mixer itself and the bus graph are `@motionscript/runtime`'s.

export { WebAudioMixer, webAudioPlatform } from "./mixer";
export { WebAudioSink, WebAudioSink as WebAudioPlayer } from "./player";
