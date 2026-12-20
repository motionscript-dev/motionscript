# @motionscript/renderer-native-win32-x64-msvc

## 1.12.0

## 1.11.0

### Patch Changes

- 2225dc9: Fixes a crash of the Windows native renderer (`mesh.wgsl changed under a hook`) on any 3D material written in WGSL (`material: { type: "surface", source, language: "wgsl" }`, what `Mat.shader` builds) and on 3D outlines: a still, a render or an export of such a scene failed on Windows only. The published Windows build compiled its shaders in with Windows line endings, which the code that hooks an author's functions into the mesh shader did not match. The hooks now read either line ending, and the repository checks shader sources out with `\n` on every platform.

## 1.10.0

## 1.9.0

## 1.8.0

## 1.7.0

## 1.6.1

## 1.6.1-alpha.0

## 1.6.0

## 1.6.0-alpha.0

## 1.5.0

## 1.4.1

## 1.4.1-alpha.0

## 1.4.0

## 1.4.0-alpha.0

## 1.3.1

## 1.3.1-alpha.0

## 1.3.0

## 1.3.0-alpha.0

## 1.2.0

## 1.2.0-alpha.1

## 1.2.0-alpha.0

## 1.1.0

### Minor Changes

- 6872853: `@motionscript/renderer-native` exports video itself: `exportBegin`, `exportFrame`, `exportFinish` and `exportAbort` draw each frame, average it down and convert it to NV12 on the GPU, and pipe it into ffmpeg from a thread of the addon's, choosing the GPU's own encoder where ffmpeg can open it (NVENC, AMF, Quick Sync, VideoToolbox) and the CPU's otherwise; `videoEncoder` says which. On an NVIDIA GPU under Vulkan (Windows, Linux), H.264 and HEVC are encoded by NVENC straight from GPU memory (`lanes`, `direct`). `@motionscript/server` encodes through it (a 10 s 1080p export on an M4 takes 1.3 s with libx264, 1.7 s with VideoToolbox) and adds `videoEncoder()` for a host choosing between routes. `read_pixels` and `HostRenderContext.readPixels` lose the `downsample` argument the previous pipeline used; `HostRenderContext.hostSurface` gives a host the surface it draws on.
- dea5953: `@motionscript/server` exports video about 2.5× faster. Each supersampled frame is averaged down to the output size on the GPU before it is read back (a quarter of the bytes, and ffmpeg no longer resizes on one core), the next frame draws while ffmpeg encodes the last, and `hardwareAcceleration` now picks the machine's hardware encoder where one works (VideoToolbox on a Mac, NVENC on an NVIDIA GPU; `'prefer-software'` keeps libx264, libx265 or libsvtav1). `@motionscript/renderer-native`'s `read_pixels` and `@motionscript/renderer`'s `HostRenderContext.readPixels` take an optional `downsample` factor.
- 5060087: Server rendering without a browser, and the packages split by platform.

  - **`@motionscript/server` replaces `@motionscript/headless`.** It renders stills and video in its own process on the machine's GPU (Metal, Vulkan or DX12) through the renderer's native build, on Node 22+, Bun and Deno 2, and encodes video (and decodes video clips and audio) with the host's ffmpeg, found on `PATH` or given as `ffmpegPath`. A host without a GPU installs Mesa's Vulkan driver (`mesa-vulkan-drivers`) and sets `softwareRender` (lavapipe on Linux, WARP on Windows; macOS has none). Playwright and Chromium are gone, and with them `bundlePage`, the page bridge types (`Bridge`, `ScreenshotRequest`, `ExportRequest`, `ConcatRequest` and their results), the `headed` option and the `BRIDGE_TIMEOUT` and `BRIDGE_INCOMPATIBLE` codes. `onPageMessage` is now `onMessage`. `hardwareAcceleration` is accepted and ignored. It no longer depends on `@motionscript/browser`.
  - **`@motionscript/runtime` is new**: what every platform runs the same way, with no DOM, GPU or Node global of its own. The frame loop (`renderTimeline`, `drawFrameAt`, `NothingToDrawError`), export geometry and default bitrates (`exportGeometry`, `motionGraphicsBitrate`), the audio mixer (`mixAudio`, `mixTimelineAudio`, `encodeWav`, `AudioBusGraph`) and the split-export scheduler (`planChunks`, `runLanes`). `mixAudio` and `mixTimelineAudio` take the platform's audio context factory and byte source (`AudioPlatform`), and `mixTimelineAudio` its text-measuring renderer.
  - **`@motionscript/browser` is the web platform only.** It no longer exports `drawFrameAt`, `renderTimeline`, `exportGeometry`, `mixAudio`, `mixTimelineAudio` or `encodeWav`, nor `mixAudio`, `encodeWav`, `AudioBusGraph` and `DEFAULT_SAMPLE_RATE` from `/audio`: import them from `@motionscript/runtime`. It adds `webAudioPlatform`, the page's audio for runtime's mixer: `mixAudio(requests, duration, { ...webAudioPlatform })`. `NothingToDrawError` is still exported.
  - **`@motionscript/renderer` adds `createHostRenderer`**: the page's storage, adapter and backend over a renderer, text shaper, image decoders and video opener a host supplies. It no longer depends on mediabunny: `createWgpuRenderer` takes the platform's video opener as `videos` (required), `@motionscript/browser` passes mediabunny over WebCodecs, and a storage adapter without one rejects a video load. A server install no longer downloads mediabunny.
  - **`@motionscript/renderer-native` is new**: the renderer's native build as a Node-API addon (loaded by Node, Bun and Deno), exporting `NativeRenderer`, its prebuilt binary in a platform package npm picks (macOS arm64 and x64, Linux x64 and arm64 with glibc, Windows x64).
