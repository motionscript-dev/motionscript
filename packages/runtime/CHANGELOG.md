# @motionscript/runtime

## 1.3.1

## 1.3.1-alpha.0

### Patch Changes

- Updated dependencies [2ef8ed0]
  - @motionscript/core@1.3.1-alpha.0

## 1.3.0

## 1.3.0-alpha.0

## 1.2.0

## 1.2.0-alpha.1

## 1.2.0-alpha.0

## 1.1.0

### Minor Changes

- 404ba46: `@motionscript/server` gains what a host building a render service or a desktop export needs: `renderVideo` takes `frames` (one segment, silent, beginning on a key frame), `onProgress`, `signal` (rejects `ABORTED`), a per-render `manifest`, `quality` and `container: 'webm'` (VP9 and Opus); `renderVideoFile` writes the video to a path instead of returning it; `mixAudio` returns the timeline's audio alone as a WAV; `setManifest` and `registerNode` change an engine after it starts; and `createServerEngine` takes `project` (a loaded module, so esbuild is only loaded for an entry file), `dynamicNodes` and a `loadBytes` hook asked before files and the network. `@motionscript/runtime` adds `exportBitrate(quality, width, height, fps, codec)`, the bitrate a `'standard'` or `'high'` export encodes at on every platform, and `DEFAULT_KEY_FRAME_INTERVAL`, which the browser exporter now reads.
- 5060087: Server rendering without a browser, and the packages split by platform.

  - **`@motionscript/server` replaces `@motionscript/headless`.** It renders stills and video in its own process on the machine's GPU (Metal, Vulkan or DX12) through the renderer's native build, on Node 22+, Bun and Deno 2, and encodes video (and decodes video clips and audio) with the host's ffmpeg, found on `PATH` or given as `ffmpegPath`. A host without a GPU installs Mesa's Vulkan driver (`mesa-vulkan-drivers`) and sets `softwareRender` (lavapipe on Linux, WARP on Windows; macOS has none). Playwright and Chromium are gone, and with them `bundlePage`, the page bridge types (`Bridge`, `ScreenshotRequest`, `ExportRequest`, `ConcatRequest` and their results), the `headed` option and the `BRIDGE_TIMEOUT` and `BRIDGE_INCOMPATIBLE` codes. `onPageMessage` is now `onMessage`. `hardwareAcceleration` is accepted and ignored. It no longer depends on `@motionscript/browser`.
  - **`@motionscript/runtime` is new**: what every platform runs the same way, with no DOM, GPU or Node global of its own. The frame loop (`renderTimeline`, `drawFrameAt`, `NothingToDrawError`), export geometry and default bitrates (`exportGeometry`, `motionGraphicsBitrate`), the audio mixer (`mixAudio`, `mixTimelineAudio`, `encodeWav`, `AudioBusGraph`) and the split-export scheduler (`planChunks`, `runLanes`). `mixAudio` and `mixTimelineAudio` take the platform's audio context factory and byte source (`AudioPlatform`), and `mixTimelineAudio` its text-measuring renderer.
  - **`@motionscript/browser` is the web platform only.** It no longer exports `drawFrameAt`, `renderTimeline`, `exportGeometry`, `mixAudio`, `mixTimelineAudio` or `encodeWav`, nor `mixAudio`, `encodeWav`, `AudioBusGraph` and `DEFAULT_SAMPLE_RATE` from `/audio`: import them from `@motionscript/runtime`. It adds `webAudioPlatform`, the page's audio for runtime's mixer: `mixAudio(requests, duration, { ...webAudioPlatform })`. `NothingToDrawError` is still exported.
  - **`@motionscript/renderer` adds `createHostRenderer`**: the page's storage, adapter and backend over a renderer, text shaper, image decoders and video opener a host supplies. It no longer depends on mediabunny: `createWgpuRenderer` takes the platform's video opener as `videos` (required), `@motionscript/browser` passes mediabunny over WebCodecs, and a storage adapter without one rejects a video load. A server install no longer downloads mediabunny.
  - **`@motionscript/renderer-native` is new**: the renderer's native build as a Node-API addon (loaded by Node, Bun and Deno), exporting `NativeRenderer`, its prebuilt binary in a platform package npm picks (macOS arm64 and x64, Linux x64 and arm64 with glibc, Windows x64).
