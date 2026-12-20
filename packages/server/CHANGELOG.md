# @motionscript/headless

## 1.12.0

### Minor Changes

- 74db401: A component can keep its own pictures, video, sound and models: files under `components/<slug>/assets/`, imported by relative path (`import logo from "./assets/logo.png"`). The import is a string naming the asset, for an image or video fill's `src`, a sound or a model; the CLI declares the files to the engine. New export: `NODE_ASSET_EXTENSIONS`, and `bundleNodeFiles` takes a media file's manifest key as its text.

### Patch Changes

- Updated dependencies [74db401]
- Updated dependencies [dd026f5]
- Updated dependencies [5b87bb2]
- Updated dependencies [03973a6]
- Updated dependencies [44c8c44]
  - @motionscript/runtime@1.12.0
  - @motionscript/renderer@1.12.0
  - @motionscript/renderer-native@1.12.0

## 1.11.0

### Minor Changes

- 85524a4: Exports can average subframes. A new `sampling` option (`{ samples, shutter, shutterAngle }`) on `session.export`, `session.image`, `exportVideo`, stills, the server's `renderVideo`/`renderImage`, and the CLI's `render`/`still` (`--samples`, `--shutter <degrees>`) draws each frame `samples` times and averages the draws in linear light. With `shutter` on, each draw is at its own time across `shutterAngle` degrees of the frame (default 180, 16 samples), so motion blurs along its real path: rotation into arcs, scale radially, letter animation letter by letter, 3D objects against the camera with correct occlusion. Each draw is also shifted by a fraction of a pixel (antialiasing, so `supersample` now defaults to 1 from 4 samples), and in 3D moves the eye across the lens (depth of field, replacing the `dof` post pass while sampling) and shadow-casting lights across their area (soft shadows). The offsets follow one fixed sequence, so a frame always comes out the same. The default is unchanged: one sample, no shutter.

  The `motionBlur` effect is now its node's own shutter (`length` the angle, `alignment` the phase): a sampled export draws its subtree at those times instead of the velocity smear, which stays for the preview and one-sample exports. A 3D viewport's new `shutter` prop (degrees) does the same for 3D. A renderer that cannot average reports an `export:samples` issue and draws each frame once.

### Patch Changes

- b20b06d: `Types.fill` and `Types.stroke` take `types`, `blend: false` and `opacity: false`: what the node draws of its paint. A host offers only that, and a value resolves to it (`limitFill`), other layer types dropped. `Paint3D`'s `stroke` is one plain colour; a mesh's `fill` draws no layer opacity.

  A mesh whose fill is a picture or a video now declares it, so the picture draws from the first frame and the video plays; before, a video drew black. The native renderer no longer fails a render on Windows when a video clip's temporary folder is still held as it is removed.

- Updated dependencies [2225dc9]
- Updated dependencies [e794395]
- Updated dependencies [47394d6]
- Updated dependencies [85524a4]
  - @motionscript/renderer@1.11.0
  - @motionscript/renderer-native@1.11.0
  - @motionscript/runtime@1.11.0

## 1.10.0

### Patch Changes

- Updated dependencies [b37f99e]
- Updated dependencies [b37f99e]
  - @motionscript/renderer@1.10.0
  - @motionscript/renderer-native@1.10.0
  - @motionscript/runtime@1.10.0

## 1.9.0

### Patch Changes

- @motionscript/renderer@1.9.0
- @motionscript/renderer-native@1.9.0
- @motionscript/runtime@1.9.0

## 1.8.0

### Patch Changes

- Updated dependencies [cc30420]
- Updated dependencies [cc30420]
  - @motionscript/renderer@1.8.0
  - @motionscript/renderer-native@1.8.0
  - @motionscript/runtime@1.8.0

## 1.7.0

### Minor Changes

- 851e12c: `bundleNodeFiles(esbuild, files)` makes one script from a component's folder (`node.tsx` and the files it imports by relative path), for `registerNode`: relative imports are inlined and bare ones are left for the registry's `require`, so a component never carries a second copy of core. esbuild is the host's (native, or esbuild-wasm in a page). `@motionscript/server` re-exports it with `componentKeyOf`, `NODE_ENTRY` and `NODE_SOURCE_EXTENSIONS`. A bundle passes through a platform's compile untouched.
- 56e8dd6: `renderImages({ frames })` draws several frames from one session; `timeline()` gives the fps, size, length and each track's frames; `layout({ frames })` gives where every drawn node sits and the extent of each text's set lines, in output pixels. `encodePng` is re-exported for a host composing frames into one picture.

### Patch Changes

- Updated dependencies [851e12c]
- Updated dependencies [b1b1a91]
- Updated dependencies [ed74c07]
  - @motionscript/runtime@1.7.0
  - @motionscript/renderer@1.7.0
  - @motionscript/renderer-native@1.7.0

## 1.6.1

### Patch Changes

- @motionscript/runtime@1.6.1
- @motionscript/renderer@1.6.1
- @motionscript/renderer-native@1.6.1

## 1.6.1-alpha.0

### Patch Changes

- @motionscript/runtime@1.6.1-alpha.0
- @motionscript/renderer@1.6.1-alpha.0
- @motionscript/renderer-native@1.6.1-alpha.0

## 1.6.0

### Patch Changes

- @motionscript/runtime@1.6.0
- @motionscript/renderer@1.6.0
- @motionscript/renderer-native@1.6.0

## 1.6.0-alpha.0

### Patch Changes

- @motionscript/runtime@1.6.0-alpha.0
- @motionscript/renderer@1.6.0-alpha.0
- @motionscript/renderer-native@1.6.0-alpha.0

## 1.5.0

### Patch Changes

- Updated dependencies [61372f1]
  - @motionscript/renderer@1.5.0
  - @motionscript/renderer-native@1.5.0
  - @motionscript/runtime@1.5.0

## 1.4.1

### Patch Changes

- @motionscript/runtime@1.4.1
- @motionscript/renderer@1.4.1
- @motionscript/renderer-native@1.4.1

## 1.4.1-alpha.0

### Patch Changes

- @motionscript/core@1.4.1-alpha.0
- @motionscript/runtime@1.4.1-alpha.0
- @motionscript/renderer@1.4.1-alpha.0
- @motionscript/renderer-native@1.4.1-alpha.0

## 1.4.0

### Patch Changes

- Updated dependencies [c3c26c7]
  - @motionscript/renderer@1.4.0
  - @motionscript/runtime@1.4.0
  - @motionscript/renderer-native@1.4.0

## 1.4.0-alpha.0

### Patch Changes

- Updated dependencies [c3c26c7]
  - @motionscript/renderer@1.4.0-alpha.0
  - @motionscript/runtime@1.4.0-alpha.0
  - @motionscript/renderer-native@1.4.0-alpha.0

## 1.3.1

### Patch Changes

- @motionscript/renderer@1.3.1
- @motionscript/renderer-native@1.3.1
- @motionscript/runtime@1.3.1

## 1.3.1-alpha.0

### Patch Changes

- Updated dependencies [2ef8ed0]
  - @motionscript/core@1.3.1-alpha.0
  - @motionscript/renderer@1.3.1-alpha.0
  - @motionscript/renderer-native@1.3.1-alpha.0
  - @motionscript/runtime@1.3.1-alpha.0

## 1.3.0

### Minor Changes

- 3dc4d36: `engine.validate(document)` reports every structural problem and every node type or command the engine cannot build (a render draws an unknown type as nothing without failing); `engine.vocabulary()` and `engine.nodeType(key)` describe what a document may name. `probeEnvironment()` (also `@motionscript/server/doctor`, which loads no native library at import) reports the Node version, the renderer build, the GPU adapter, ffmpeg and ffprobe and the audio mixer, each with the fix for this OS. The audio mixer now loads only for a render that mixes, so stills render, and the package imports, without PipeWire on Linux.

### Patch Changes

- @motionscript/renderer@1.3.0
- @motionscript/renderer-native@1.3.0
- @motionscript/runtime@1.3.0

## 1.3.0-alpha.0

### Minor Changes

- 3dc4d36: `engine.validate(document)` reports every structural problem and every node type or command the engine cannot build (a render draws an unknown type as nothing without failing); `engine.vocabulary()` and `engine.nodeType(key)` describe what a document may name. `probeEnvironment()` (also `@motionscript/server/doctor`, which loads no native library at import) reports the Node version, the renderer build, the GPU adapter, ffmpeg and ffprobe and the audio mixer, each with the fix for this OS. The audio mixer now loads only for a render that mixes, so stills render, and the package imports, without PipeWire on Linux.

### Patch Changes

- @motionscript/renderer@1.3.0-alpha.0
- @motionscript/renderer-native@1.3.0-alpha.0
- @motionscript/runtime@1.3.0-alpha.0

## 1.2.0

### Patch Changes

- Updated dependencies [fc45d70]
- Updated dependencies [6713f61]
- Updated dependencies [1b62cfb]
- Updated dependencies [01b0c8d]
- Updated dependencies [cc54a6a]
- Updated dependencies [01b0c8d]
- Updated dependencies [2f15145]
- Updated dependencies [965fb31]
  - @motionscript/renderer@1.2.0
  - @motionscript/renderer-native@1.2.0
  - @motionscript/runtime@1.2.0

## 1.2.0-alpha.1

### Patch Changes

- Updated dependencies [cc54a6a]
- Updated dependencies [2f15145]
  - @motionscript/renderer@1.2.0-alpha.1
  - @motionscript/renderer-native@1.2.0-alpha.1
  - @motionscript/runtime@1.2.0-alpha.1

## 1.2.0-alpha.0

### Patch Changes

- Updated dependencies [fc45d70]
- Updated dependencies [6713f61]
- Updated dependencies [1b62cfb]
- Updated dependencies [01b0c8d]
- Updated dependencies [01b0c8d]
- Updated dependencies [965fb31]
  - @motionscript/renderer@1.2.0-alpha.0
  - @motionscript/renderer-native@1.2.0-alpha.0
  - @motionscript/runtime@1.2.0-alpha.0

## 1.1.0

### Minor Changes

- 6872853: `@motionscript/renderer-native` exports video itself: `exportBegin`, `exportFrame`, `exportFinish` and `exportAbort` draw each frame, average it down and convert it to NV12 on the GPU, and pipe it into ffmpeg from a thread of the addon's, choosing the GPU's own encoder where ffmpeg can open it (NVENC, AMF, Quick Sync, VideoToolbox) and the CPU's otherwise; `videoEncoder` says which. On an NVIDIA GPU under Vulkan (Windows, Linux), H.264 and HEVC are encoded by NVENC straight from GPU memory (`lanes`, `direct`). `@motionscript/server` encodes through it (a 10 s 1080p export on an M4 takes 1.3 s with libx264, 1.7 s with VideoToolbox) and adds `videoEncoder()` for a host choosing between routes. `read_pixels` and `HostRenderContext.readPixels` lose the `downsample` argument the previous pipeline used; `HostRenderContext.hostSurface` gives a host the surface it draws on.
- dea5953: `@motionscript/server` exports video about 2.5× faster. Each supersampled frame is averaged down to the output size on the GPU before it is read back (a quarter of the bytes, and ffmpeg no longer resizes on one core), the next frame draws while ffmpeg encodes the last, and `hardwareAcceleration` now picks the machine's hardware encoder where one works (VideoToolbox on a Mac, NVENC on an NVIDIA GPU; `'prefer-software'` keeps libx264, libx265 or libsvtav1). `@motionscript/renderer-native`'s `read_pixels` and `@motionscript/renderer`'s `HostRenderContext.readPixels` take an optional `downsample` factor.
- 404ba46: `@motionscript/server` gains what a host building a render service or a desktop export needs: `renderVideo` takes `frames` (one segment, silent, beginning on a key frame), `onProgress`, `signal` (rejects `ABORTED`), a per-render `manifest`, `quality` and `container: 'webm'` (VP9 and Opus); `renderVideoFile` writes the video to a path instead of returning it; `mixAudio` returns the timeline's audio alone as a WAV; `setManifest` and `registerNode` change an engine after it starts; and `createServerEngine` takes `project` (a loaded module, so esbuild is only loaded for an entry file), `dynamicNodes` and a `loadBytes` hook asked before files and the network. `@motionscript/runtime` adds `exportBitrate(quality, width, height, fps, codec)`, the bitrate a `'standard'` or `'high'` export encodes at on every platform, and `DEFAULT_KEY_FRAME_INTERVAL`, which the browser exporter now reads.
- 5060087: Server rendering without a browser, and the packages split by platform.

  - **`@motionscript/server` replaces `@motionscript/headless`.** It renders stills and video in its own process on the machine's GPU (Metal, Vulkan or DX12) through the renderer's native build, on Node 22+, Bun and Deno 2, and encodes video (and decodes video clips and audio) with the host's ffmpeg, found on `PATH` or given as `ffmpegPath`. A host without a GPU installs Mesa's Vulkan driver (`mesa-vulkan-drivers`) and sets `softwareRender` (lavapipe on Linux, WARP on Windows; macOS has none). Playwright and Chromium are gone, and with them `bundlePage`, the page bridge types (`Bridge`, `ScreenshotRequest`, `ExportRequest`, `ConcatRequest` and their results), the `headed` option and the `BRIDGE_TIMEOUT` and `BRIDGE_INCOMPATIBLE` codes. `onPageMessage` is now `onMessage`. `hardwareAcceleration` is accepted and ignored. It no longer depends on `@motionscript/browser`.
  - **`@motionscript/runtime` is new**: what every platform runs the same way, with no DOM, GPU or Node global of its own. The frame loop (`renderTimeline`, `drawFrameAt`, `NothingToDrawError`), export geometry and default bitrates (`exportGeometry`, `motionGraphicsBitrate`), the audio mixer (`mixAudio`, `mixTimelineAudio`, `encodeWav`, `AudioBusGraph`) and the split-export scheduler (`planChunks`, `runLanes`). `mixAudio` and `mixTimelineAudio` take the platform's audio context factory and byte source (`AudioPlatform`), and `mixTimelineAudio` its text-measuring renderer.
  - **`@motionscript/browser` is the web platform only.** It no longer exports `drawFrameAt`, `renderTimeline`, `exportGeometry`, `mixAudio`, `mixTimelineAudio` or `encodeWav`, nor `mixAudio`, `encodeWav`, `AudioBusGraph` and `DEFAULT_SAMPLE_RATE` from `/audio`: import them from `@motionscript/runtime`. It adds `webAudioPlatform`, the page's audio for runtime's mixer: `mixAudio(requests, duration, { ...webAudioPlatform })`. `NothingToDrawError` is still exported.
  - **`@motionscript/renderer` adds `createHostRenderer`**: the page's storage, adapter and backend over a renderer, text shaper, image decoders and video opener a host supplies. It no longer depends on mediabunny: `createWgpuRenderer` takes the platform's video opener as `videos` (required), `@motionscript/browser` passes mediabunny over WebCodecs, and a storage adapter without one rejects a video load. A server install no longer downloads mediabunny.
  - **`@motionscript/renderer-native` is new**: the renderer's native build as a Node-API addon (loaded by Node, Bun and Deno), exporting `NativeRenderer`, its prebuilt binary in a platform package npm picks (macOS arm64 and x64, Linux x64 and arm64 with glibc, Windows x64).

### Patch Changes

- 1aa00dd: A sound file or a video's own sound is heard in the mix when its MP4 index follows its media, as phones and most editors write it: sources are decoded from a file rather than piped into ffmpeg, which decoded nothing from such a file past a megabyte or so (a sound track failed the render with `no audio in the source`).
- Updated dependencies [6872853]
- Updated dependencies [dea5953]
- Updated dependencies [404ba46]
- Updated dependencies [5060087]
  - @motionscript/renderer-native@1.1.0
  - @motionscript/renderer@1.1.0
  - @motionscript/runtime@1.1.0

## 1.0.0

### Patch Changes

- Updated dependencies [b05007b]
  - @motionscript/core@1.0.0
  - @motionscript/browser@1.0.0
  - @motionscript/renderer@1.0.0

## 0.6.0

### Patch Changes

- Updated dependencies [5c1a616]
  - @motionscript/renderer@0.6.0
  - @motionscript/browser@0.6.0

## 0.5.2

### Patch Changes

- Updated dependencies [fac631e]
  - @motionscript/renderer@0.5.2
  - @motionscript/browser@0.5.2

## 0.5.1

### Patch Changes

- @motionscript/browser@0.5.1
- @motionscript/renderer@0.5.1

## 0.5.0

### Patch Changes

- Updated dependencies [48b5239]
- Updated dependencies [750861c]
  - @motionscript/renderer@0.5.0
  - @motionscript/browser@0.5.0

## 0.4.1-alpha.1

### Patch Changes

- Updated dependencies [750861c]
  - @motionscript/renderer@0.4.1-alpha.1
  - @motionscript/browser@0.4.1-alpha.1

## 0.4.1-alpha.0

### Patch Changes

- Updated dependencies [48b5239]
- Updated dependencies [48b5239]
- Updated dependencies [eb66dc5]
- Updated dependencies [321ceb0]
  - @motionscript/core@0.4.1-alpha.0
  - @motionscript/renderer@0.4.1-alpha.0
  - @motionscript/browser@0.4.1-alpha.0

## 0.4.0

### Patch Changes

- @motionscript/browser@0.4.0
- @motionscript/renderer@0.4.0

## 0.4.0-alpha.0

### Patch Changes

- @motionscript/browser@0.4.0-alpha.0
- @motionscript/renderer@0.4.0-alpha.0

## 0.3.0

### Patch Changes

- @motionscript/browser@0.3.0
- @motionscript/renderer@0.3.0

## 0.2.0

### Patch Changes

- e279864: **Breaking:** the deprecated shims and dead exports are gone. Core drops the `SceneDocument`, `SceneEffect`, `SceneTimeline`, `integrateSpeedToSceneTime` and `sourceTimeAtSceneElapsed` aliases, `Sound.sceneDurationFor`, the `Precomp*` aliases of the asset-timeline names, `ImageFilters` and `VideoFilters` (use `Adjustments` and `VideoAdjustments`), `PropertyMeta.withdrawn`, `AssetTimelineOptions.lifespans`, and the unused `opacity` and `blend` of per-shape descriptors (`ShapeState`). The `filters` prop of image and video fills is removed too: write the grade as `preset: { adjustments }`. Documents move to format 3, and opening one that carries `filters` on a media fill moves it into `preset.adjustments`. Also removed as unused: `sampleParam`, `IDENTITY_AFFINE3`, `neutralPreset`, `resolveMediaPreset`'s second argument, `paramAtDistance`, `arcPointFunction`, `segmentChord`, `isStyleOnlySegment`, `withTransformDescriptor`, `easeKey`, `isParentNode`, `AudioParams`, `ResolvedSoundProps`, `StarProps`, `RotatedBoxProps`, `ModelView3DProps` and `NumberNodeFormat`. In headless, `Semaphore`, `withDeadline`, `toRenderError` and `cleanPageErrorMessage` were internal and are deleted.

  Migration: a stored document needs nothing done to it. Opening a format 2 document moves a media fill's `filters` into `preset.adjustments` (dropped where `preset.adjustments` already states the grade), and saving it writes format 3. Code that named a removed export uses what it aliased: `Adjustments` for `ImageFilters`, `VideoAdjustments` for `VideoFilters`, and the asset-timeline names for the `Precomp*` aliases.

- Updated dependencies [1810e8a]
- Updated dependencies [5edc8b5]
- Updated dependencies [9024e08]
- Updated dependencies [6b89575]
- Updated dependencies [e279864]
- Updated dependencies [e279864]
- Updated dependencies [e9db554]
- Updated dependencies [e0283cc]
- Updated dependencies [7cd4e53]
- Updated dependencies [0b752d6]
- Updated dependencies [d67777c]
  - @motionscript/renderer@0.2.0
  - @motionscript/browser@0.2.0

## 0.1.1-alpha.5

### Patch Changes

- Updated dependencies [5edc8b5]
- Updated dependencies [e0283cc]
- Updated dependencies [0b752d6]
  - @motionscript/renderer@0.1.1-alpha.5
  - @motionscript/browser@0.1.1-alpha.5

## 0.1.1-alpha.4

### Patch Changes

- Updated dependencies [d67777c]
  - @motionscript/renderer@0.1.1-alpha.4
  - @motionscript/browser@0.1.1-alpha.4

## 0.1.1-alpha.3

### Patch Changes

- @motionscript/browser@0.1.1-alpha.3
- @motionscript/renderer@0.1.1-alpha.3

## 0.1.1-alpha.2

### Patch Changes

- @motionscript/browser@0.1.1-alpha.2
- @motionscript/renderer@0.1.1-alpha.2

## 0.1.1-alpha.1

### Patch Changes

- Updated dependencies [1810e8a]
- Updated dependencies [9024e08]
  - @motionscript/renderer@0.1.1-alpha.1
  - @motionscript/browser@0.1.1-alpha.1

## 0.1.1-alpha.0

### Patch Changes

- e279864: **Breaking:** the deprecated shims and dead exports are gone. Core drops the `SceneDocument`, `SceneEffect`, `SceneTimeline`, `integrateSpeedToSceneTime` and `sourceTimeAtSceneElapsed` aliases, `Sound.sceneDurationFor`, the `Precomp*` aliases of the asset-timeline names, `ImageFilters` and `VideoFilters` (use `Adjustments` and `VideoAdjustments`), `PropertyMeta.withdrawn`, `AssetTimelineOptions.lifespans`, and the unused `opacity` and `blend` of per-shape descriptors (`ShapeState`). The `filters` prop of image and video fills is removed too: write the grade as `preset: { adjustments }`. Documents move to format 3, and opening one that carries `filters` on a media fill moves it into `preset.adjustments`. Also removed as unused: `sampleParam`, `IDENTITY_AFFINE3`, `neutralPreset`, `resolveMediaPreset`'s second argument, `paramAtDistance`, `arcPointFunction`, `segmentChord`, `isStyleOnlySegment`, `withTransformDescriptor`, `easeKey`, `isParentNode`, `AudioParams`, `ResolvedSoundProps`, `StarProps`, `RotatedBoxProps`, `ModelView3DProps` and `NumberNodeFormat`. In headless, `Semaphore`, `withDeadline`, `toRenderError` and `cleanPageErrorMessage` were internal and are deleted.

  Migration: a stored document needs nothing done to it. Opening a format 2 document moves a media fill's `filters` into `preset.adjustments` (dropped where `preset.adjustments` already states the grade), and saving it writes format 3. Code that named a removed export uses what it aliased: `Adjustments` for `ImageFilters`, `VideoAdjustments` for `VideoFilters`, and the asset-timeline names for the `Precomp*` aliases.

- Updated dependencies [3630b74]
- Updated dependencies [1c43a37]
- Updated dependencies [6b89575]
- Updated dependencies [e279864]
- Updated dependencies [e279864]
- Updated dependencies [e9db554]
- Updated dependencies [7cd4e53]
  - @motionscript/core@0.1.1-alpha.0
  - @motionscript/renderer@0.1.1-alpha.0
  - @motionscript/browser@0.1.1-alpha.0

## 0.1.0

### Patch Changes

- Updated dependencies [d2241c3]
- Updated dependencies [2026625]
  - @motionscript/renderer@0.1.0
  - @motionscript/browser@0.1.0

## 0.1.0-alpha.10

### Patch Changes

- Updated dependencies [d2241c3]
- Updated dependencies [2026625]
  - @motionscript/renderer@0.1.0-alpha.10
  - @motionscript/browser@0.1.0-alpha.10

## 0.1.0-alpha.9

### Patch Changes

- @motionscript/browser@0.1.0-alpha.9
- @motionscript/renderer@0.1.0-alpha.9

## 0.1.0-alpha.8

### Patch Changes

- @motionscript/browser@0.1.0-alpha.8
- @motionscript/renderer@0.1.0-alpha.8

## 0.1.0-alpha.7

### Patch Changes

- @motionscript/browser@0.1.0-alpha.7
- @motionscript/canvaskit@0.1.0-alpha.7

## 0.1.0-alpha.6

### Minor Changes

- aa75a19: A source-string node default-exports a component, and is written with calls.

  - `Registry.addNodeFromSource`, `engine.registerNode(source)` and a string in `nodes` (browser and headless) take a script whose default export is a component (`export default component2d({ key: "…", … })`), not a class decorated with `@node(...)`.
  - `DynamicNodeConfig.jsxRuntime` is gone, and browser's default compiler reads TypeScript without JSX or decorators: a script with JSX fails to compile, and one that requires `@motionscript/sdk/jsx-runtime` fails to link. The CDN build no longer imports `@motionscript/core/jsx/jsx-runtime`, so an import map need not name it.

### Patch Changes

- Updated dependencies [aa75a19]
  - @motionscript/browser@0.1.0-alpha.6
  - @motionscript/canvaskit@0.1.0-alpha.6

## 0.1.0-alpha.5

### Patch Changes

- 1778355: `@motionscript/core` is now a peer dependency of `@motionscript/headless`, as it is of every other package built on it, so the project entry and the page share the one copy your project installs. Install it beside the engine (`npm install @motionscript/headless @motionscript/core`; npm 7 and later add it by themselves). `@motionscript/browser` and `@motionscript/canvaskit` stay dependencies, now with a caret range rather than the exact version they were packed with.

  `renderVideo` with `softwareRender: true` (or `MS_SOFTWARE_RENDER=1`) no longer hangs on Windows. There the engine asks ANGLE for SwiftShader (`--use-angle=swiftshader`) instead of `--use-gl=swiftshader`, which left Chromium's H.264 encoder unable to finish; WebGL draws on the same SwiftShader device either way. Other platforms launch with the same flags as before.

- The headless engine can export a video across several pages at once, and an export can render a range of frames.

  - `@motionscript/headless`: `renderVideo({ concurrency })` cuts the timeline into that many contiguous runs of frames, renders and encodes each in a page of its own (one Chromium, one bundle), and joins them with `concatVideoSegments` without re-encoding. Every segment gets the same codec, bitrate and hardware acceleration and begins on a key frame; the audio is mixed once over the whole timeline with `mixTimelineAudio`. The default of 1 exports in one page as before. The added pages stay open for the next export. Segments that still cannot be joined fall back to a one-page export, with the reason on stderr.
  - `@motionscript/headless`: `renderVideo` also takes `supersample`, `codec`, `bitrate`, `hardwareAcceleration` and `includeAudio`, which reach the browser exporter, and `parseConcurrency` is exported beside the other option parsers. The page bridge has `countFrames()` and `concatSegments()`, and a bundle without them is `BRIDGE_INCOMPATIBLE`.
  - `@motionscript/headless`: `renderVideo` sends the document into the page as its JSON text (a caller may pass the text itself), because Playwright carries a 5000-node object in about 1.4 s and its text in about 0.2 s. The page exports through `exportVideo` without opening a session, whose controller discovered every track on frame 0 only for the exporter to discover them again.
  - `@motionscript/core`: `ExportVideoRequest` (so `session.export`) takes `frames: { start, end }`, a `FrameRange` with `end` excluded.
  - `@motionscript/skia-render` and `@motionscript/browser`: `renderTimeline` and `exportVideo` take `frames` too. A range renders those frames alone, timestamped from 0, discovers only the tracks they touch, and is always silent: it is one segment of a split export. A range that is empty or leaves the timeline throws a `RangeError` before anything is encoded.

- da6f97a: Every package ships a `NOTICE`, and a browser build lists what it bundles.

  - Each tarball carries the repository `NOTICE`: the copyright line and the MIT attributions for the noise functions in `skia-render`'s fractal-noise fill (David Hoskins' "Hash without Sine", Inigo Quilez's 2D simplex noise).
  - `@motionscript/canvaskit` ships `THIRD_PARTY_NOTICES.txt` with the licences of the libraries compiled into the binary: FreeType, HarfBuzz, ICU 74, zlib, libpng, Brotli, WOFF2, Emscripten and musl.
  - `dist/browser/manifest.json` gains `thirdParty`, the packages the browser build bundled (`name`, `version`, `license`), and their licence and NOTICE files are written to `dist/browser/THIRD_PARTY_LICENSES.txt`. `@motionscript/browser` bundles mediabunny (MPL-2.0, unmodified; source at https://github.com/Vanilagy/mediabunny), esbuild-wasm and three; `@motionscript/math` bundles MathJax.

- Updated dependencies [da6f97a]
- Updated dependencies
- Updated dependencies [da6f97a]
- Updated dependencies [1778355]
  - @motionscript/browser@0.1.0-alpha.5
  - @motionscript/canvaskit@0.1.0-alpha.5

## 0.1.0-alpha.4

### Minor Changes

- 8e9afad: One frame/time conversion and one `FrameSpec`, and fixes to browser playback and export.

  - Core exports `clipFrameToTime`, `clipTimeToFrame`, `frameSpecAtTime`, `FrameSpec` and `DEFAULT_OUTPUT`. The conversion is tolerant of float error: a time within a few ulps of a whole frame is that frame. The playback controller, `Session.seek`, track placement and the evaluator all use it. Before, `currentFrame` read one frame early for 2 to 6 percent of frames (frame 123 at 60 fps), so a document swap after `seek(123)` repainted frame 122, and `trackFrameCount` gained a frame when a length on a boundary landed an ulp high (4.15 s at 60 fps counted 250, not 249).
  - `FrameSpec` is declared once, in core, and re-exported by `@motionscript/browser` and `@motionscript/headless`; the browser's `DEFAULT_OUTPUT` and the React hook's fallback are core's defaults. The React playhead reads the frame the clock reports through the same conversion.
  - `WebTicker` no longer stalls a looping host: the end of a run is read again after listeners and tick callbacks have run, a final tick always fires, and a finished run pauses itself. `play` is synchronous, as `Ticker.play` is typed, so a `pause` or `seek` in the same turn works; a rejected `AudioContext.resume()` pauses and logs.
  - A supersampled export draws into a canvas that is a whole multiple of the output, so an odd-sized viewport is no longer stretched by about 1 percent.
  - `StillRenderer.toBytes`, `toBlob` and `toDataURL` throw before any frame has been drawn onto the surface, instead of encoding blank pixels.

### Patch Changes

- 7f8b4d0: A project entry whose first import is `@motionscript/sdk`, directly or through a component kit, now starts. Its page used to fail with `Class extends value undefined` and time out waiting for the bridge: honouring packages' `sideEffects: false`, esbuild left a module the lazily loaded entry shares with the engine unstarted on the engine's side (evanw/esbuild#1490), so the page bundle now ignores `sideEffects`. The bundle cache is keyed on the builder too, so a bundle cached by an earlier version is rebuilt.
- 4d4e5b0: Start-up failures in the headless engine are reported and cleaned up, and the React player's transport keeps the clock and its state in step.

  - `@motionscript/headless`: a project entry that throws while it loads now rejects `start()` at once with `START_FAILED` and the cause, instead of waiting 60 seconds for `BRIDGE_TIMEOUT`. The page entry imports the project dynamically, so the throw is a rejection the entry already handles.
  - `@motionscript/headless`: a `start()` that fails closes the Chromium it launched, so a retry no longer leaks the first browser, and a `close()` that lands while the engine is booting ends the boot with `CLOSED` instead of letting it finish on a closed engine.
  - `@motionscript/react`: `seek()` then `play()` in one batch while already playing left the clock paused with `isPlaying` still `true`. `play()` and `pause()` now drive the controller as well as the state.
  - `@motionscript/react`: a session rebuild while playing (a different engine, viewport size or fps) used to park the new session with a seek that paused it. A player that was playing now resumes once the park has landed, unless a newer seek or a pause came first. The README and CLAUDE.md say which changes rebuild the session.

- 55a3b69: A still, a screenshot or an export refuses a font family the manifest does not describe.

  - A text node naming a family with no manifest entry was shaped against the fallback face, with a console warning, and the frame was returned as if it were the document's. Described later, the same document draws differently, so a frame stored or encoded in the meantime was the wrong one. `StorageAdapter` now throws `AssetNotLoadedError` (`assetType: "font"`, `src` the family) for it when its `DecodePolicy` is `"exact"`, which every still, screenshot and export sets while it draws. Nothing is remembered of the refusal, so a renderer handed a manifest that describes the family loads it on the next render.
  - A preview is unchanged: an undescribed family draws in the fallback face, with the warning, until a manifest describes it. The warning is no longer printed for a still or an export, which now fail instead.
  - A text node that names no family at all is refused by `requireFontFamily`, as before.
  - `renderImage` and `renderVideo` in `@motionscript/headless` reject with the page's error for such a document, where they used to return a frame with no text in it.

- Updated dependencies [cd1c774]
- Updated dependencies [c9535a6]
- Updated dependencies [997dd9e]
- Updated dependencies [413b08e]
- Updated dependencies [ada534c]
- Updated dependencies [7f8b4d0]
- Updated dependencies [158723b]
- Updated dependencies [3627b1a]
- Updated dependencies [75b6908]
- Updated dependencies [7f8b4d0]
- Updated dependencies [217ae88]
- Updated dependencies [7f8b4d0]
- Updated dependencies [7f8b4d0]
- Updated dependencies [217ae88]
- Updated dependencies [7f8b4d0]
- Updated dependencies [7f8b4d0]
- Updated dependencies [7f8b4d0]
- Updated dependencies [3eefc7e]
- Updated dependencies [8e9afad]
- Updated dependencies [217ae88]
- Updated dependencies [c9535a6]
- Updated dependencies [cd420db]
- Updated dependencies [55a3b69]
- Updated dependencies [7f8b4d0]
- Updated dependencies [96ed4d4]
- Updated dependencies [7c07443]
  - @motionscript/core@0.1.0-alpha.4
  - @motionscript/browser@0.1.0-alpha.4
  - @motionscript/canvaskit@0.1.0-alpha.4

## 0.1.0-alpha.3

### Patch Changes

- 5f74bde: The engine serves only files inside `assetsDir`. Its traversal check compared path strings, so a document could read a file in a sibling directory whose name starts with the assets directory's (`public-secret` beside `public`) by asking for `/..%2Fpublic-secret%2Fx.txt`. A path now has to resolve inside the directory, and its real path has to as well, so a symlink inside it that points out is refused too. A malformed percent escape is a 404 rather than an error in the route handler.
- 8f8416d: An installed `@motionscript/headless` can render. The page harness its bundle compiles (`src/page/harness.ts`) was left out of the published package, so an engine started anywhere outside this repository failed with `START_FAILED: Could not bundle the project entry`. The package now ships the harness, and the engine reads it from the same path whether it is installed or not.
- Updated dependencies [1f00320]
- Updated dependencies [47b6b7d]
- Updated dependencies [6697bb4]
- Updated dependencies [979a467]
- Updated dependencies [e2ce45c]
- Updated dependencies [42e9217]
- Updated dependencies [ffd26fd]
- Updated dependencies [1c48469]
- Updated dependencies [59c9944]
  - @motionscript/browser@0.1.0-alpha.3
  - @motionscript/core@0.1.0-alpha.3
  - @motionscript/canvaskit@0.1.0-alpha.3

## 0.1.0-alpha.2

### Patch Changes

- Updated dependencies [0227e28]
  - @motionscript/core@0.1.0-alpha.2
  - @motionscript/browser@0.1.0-alpha.2
  - @motionscript/canvaskit@0.1.0-alpha.2

## 0.1.0-alpha.1

### Patch Changes

- Updated dependencies [59cecba]
- Updated dependencies [59cecba]
  - @motionscript/core@0.1.0-alpha.1
  - @motionscript/browser@0.1.0-alpha.1
  - @motionscript/canvaskit@0.1.0-alpha.1

## 0.1.0-alpha.0

Initial release.
