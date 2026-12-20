# @motionscript/runtime

## 1.12.0

### Minor Changes

- 74db401: A component can keep its own pictures, video, sound and models: files under `components/<slug>/assets/`, imported by relative path (`import logo from "./assets/logo.png"`). The import is a string naming the asset, for an image or video fill's `src`, a sound or a model; the CLI declares the files to the engine. New export: `NODE_ASSET_EXTENSIONS`, and `bundleNodeFiles` takes a media file's manifest key as its text.
- 44c8c44: **Breaking:** the theme belongs to the clip, not the process. `setTheme` is removed: each clip resolves colour names and text variants against its own `theme`, else its project's, so sessions, exports and stills with different themes can run interleaved in one process and each gets its own colours. Clip themes are honoured on every track of a project (before, only the project's theme was applied).

  `withTheme(theme, run)` runs synchronous work with a theme in scope (it throws for a `run` that returns a promise), `themeScope(tokens)` prepares `ThemeTokens` once, `activeTheme()` reads the scope in force (`NO_THEME` outside any), and `parseColor` and `getTypographyPreset` take a scope as an optional last argument. `ClipInstance` takes the project theme as a fourth argument and exposes its `theme` and `run(body)`. `resolveEffectColors` parses an effect list's colours for a renderer that packs them after the frame is recorded.

  Migration: stored documents need no change. A host that called `setTheme` puts the theme on the project or clip, or wraps synchronous work in `withTheme`.

## 1.11.0

### Minor Changes

- 85524a4: Exports can average subframes. A new `sampling` option (`{ samples, shutter, shutterAngle }`) on `session.export`, `session.image`, `exportVideo`, stills, the server's `renderVideo`/`renderImage`, and the CLI's `render`/`still` (`--samples`, `--shutter <degrees>`) draws each frame `samples` times and averages the draws in linear light. With `shutter` on, each draw is at its own time across `shutterAngle` degrees of the frame (default 180, 16 samples), so motion blurs along its real path: rotation into arcs, scale radially, letter animation letter by letter, 3D objects against the camera with correct occlusion. Each draw is also shifted by a fraction of a pixel (antialiasing, so `supersample` now defaults to 1 from 4 samples), and in 3D moves the eye across the lens (depth of field, replacing the `dof` post pass while sampling) and shadow-casting lights across their area (soft shadows). The offsets follow one fixed sequence, so a frame always comes out the same. The default is unchanged: one sample, no shutter.

  The `motionBlur` effect is now its node's own shutter (`length` the angle, `alignment` the phase): a sampled export draws its subtree at those times instead of the velocity smear, which stays for the preview and one-sample exports. A 3D viewport's new `shutter` prop (degrees) does the same for 3D. A renderer that cannot average reports an `export:samples` issue and draws each frame once.

## 1.10.0

## 1.9.0

## 1.8.0

## 1.7.0

### Minor Changes

- 851e12c: `bundleNodeFiles(esbuild, files)` makes one script from a component's folder (`node.tsx` and the files it imports by relative path), for `registerNode`: relative imports are inlined and bare ones are left for the registry's `require`, so a component never carries a second copy of core. esbuild is the host's (native, or esbuild-wasm in a page). `@motionscript/server` re-exports it with `componentKeyOf`, `NODE_ENTRY` and `NODE_SOURCE_EXTENSIONS`. A bundle passes through a platform's compile untouched.

## 1.6.1

## 1.6.1-alpha.0

## 1.6.0

## 1.6.0-alpha.0

## 1.5.0

## 1.4.1

## 1.4.1-alpha.0

### Patch Changes

- @motionscript/core@1.4.1-alpha.0

## 1.4.0

### Minor Changes

- c3c26c7: **Breaking:** pre-launch removal of deprecated and never-working API. These would take a major release by the repo's rules; they ship in a minor because the engine has not launched and has no outside users yet.

  - SkSL: a shader fill or effect whose `language` is not `"wgsl"` is no longer reported as SkSL. It still draws nothing, and is now a `missing` render issue (`fill:shader:<language>`, `effect:shader:<language>`) instead of a `shader` issue with feature `fill:shader-sksl` / `effect:shader-sksl`. The `shader` effect's `language` param lists only `"wgsl"`.
  - GLSL 3D shaders, which never drew: `ShaderMaterial3D`, the `Mat.shader({ vertex, fragment })` overload and the `shaderPass` post effect are gone, with their development warnings. A stored material of `type: "shader"` draws as a plain standard material and is reported as a `missing` issue (`3d:material:shader`); a stored pass of a type the renderer has no code for is skipped and reported as `3d:post:<type>`.
  - `@motionscript/core/experimental` is gone: import the factories, `Types` and modules from `@motionscript/sdk` (`Corners` is `Shapes.corners`, `TextStyle` is `Typeface`).
  - `toRenderIssue` is gone, and `CanvasRenderContext2D.takeRenderIssues()` returns `RenderIssue[]`: a backend reports typed issues only.
  - Validation and build no longer name pre-1.0 forms. A clip's `constants`, a project's `visualTracks`, `audioTracks`, `backgrounds`, `overlays`, `commands` and `constants`, and an audio node's `filters` are now ignored like any other field the format does not have; an `add`, `remove` or `variable` command gets the ordinary "has no command" error, without a hint.

  Migration: nothing runs on open, and no 1.x document draws differently: every removed input drew nothing before and draws nothing now. A host that keeps rows with a non-WGSL shader, a GLSL `shader` material or a `shaderPass` pass should port them to WGSL (`Mat.shader(source)`, `Post.shader(source)`) or drop them; a host that matched the `fill:shader-sksl` / `effect:shader-sksl` features should match `fill:shader:` / `effect:shader:` `missing` issues instead.

## 1.4.0-alpha.0

### Minor Changes

- c3c26c7: **Breaking:** pre-launch removal of deprecated and never-working API. These would take a major release by the repo's rules; they ship in a minor because the engine has not launched and has no outside users yet.

  - SkSL: a shader fill or effect whose `language` is not `"wgsl"` is no longer reported as SkSL. It still draws nothing, and is now a `missing` render issue (`fill:shader:<language>`, `effect:shader:<language>`) instead of a `shader` issue with feature `fill:shader-sksl` / `effect:shader-sksl`. The `shader` effect's `language` param lists only `"wgsl"`.
  - GLSL 3D shaders, which never drew: `ShaderMaterial3D`, the `Mat.shader({ vertex, fragment })` overload and the `shaderPass` post effect are gone, with their development warnings. A stored material of `type: "shader"` draws as a plain standard material and is reported as a `missing` issue (`3d:material:shader`); a stored pass of a type the renderer has no code for is skipped and reported as `3d:post:<type>`.
  - `@motionscript/core/experimental` is gone: import the factories, `Types` and modules from `@motionscript/sdk` (`Corners` is `Shapes.corners`, `TextStyle` is `Typeface`).
  - `toRenderIssue` is gone, and `CanvasRenderContext2D.takeRenderIssues()` returns `RenderIssue[]`: a backend reports typed issues only.
  - Validation and build no longer name pre-1.0 forms. A clip's `constants`, a project's `visualTracks`, `audioTracks`, `backgrounds`, `overlays`, `commands` and `constants`, and an audio node's `filters` are now ignored like any other field the format does not have; an `add`, `remove` or `variable` command gets the ordinary "has no command" error, without a hint.

  Migration: nothing runs on open, and no 1.x document draws differently: every removed input drew nothing before and draws nothing now. A host that keeps rows with a non-WGSL shader, a GLSL `shader` material or a `shaderPass` pass should port them to WGSL (`Mat.shader(source)`, `Post.shader(source)`) or drop them; a host that matched the `fill:shader-sksl` / `effect:shader-sksl` features should match `fill:shader:` / `effect:shader:` `missing` issues instead.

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
