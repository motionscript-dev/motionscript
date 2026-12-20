# @motionscript/browser

## 1.12.0

### Minor Changes

- 44c8c44: **Breaking:** the theme belongs to the clip, not the process. `setTheme` is removed: each clip resolves colour names and text variants against its own `theme`, else its project's, so sessions, exports and stills with different themes can run interleaved in one process and each gets its own colours. Clip themes are honoured on every track of a project (before, only the project's theme was applied).

  `withTheme(theme, run)` runs synchronous work with a theme in scope (it throws for a `run` that returns a promise), `themeScope(tokens)` prepares `ThemeTokens` once, `activeTheme()` reads the scope in force (`NO_THEME` outside any), and `parseColor` and `getTypographyPreset` take a scope as an optional last argument. `ClipInstance` takes the project theme as a fourth argument and exposes its `theme` and `run(body)`. `resolveEffectColors` parses an effect list's colours for a renderer that packs them after the frame is recorded.

  Migration: stored documents need no change. A host that called `setTheme` puts the theme on the project or clip, or wraps synchronous work in `withTheme`.

### Patch Changes

- Updated dependencies [74db401]
- Updated dependencies [dd026f5]
- Updated dependencies [5b87bb2]
- Updated dependencies [03973a6]
- Updated dependencies [44c8c44]
  - @motionscript/runtime@1.12.0
  - @motionscript/renderer@1.12.0

## 1.11.0

### Minor Changes

- 85524a4: Exports can average subframes. A new `sampling` option (`{ samples, shutter, shutterAngle }`) on `session.export`, `session.image`, `exportVideo`, stills, the server's `renderVideo`/`renderImage`, and the CLI's `render`/`still` (`--samples`, `--shutter <degrees>`) draws each frame `samples` times and averages the draws in linear light. With `shutter` on, each draw is at its own time across `shutterAngle` degrees of the frame (default 180, 16 samples), so motion blurs along its real path: rotation into arcs, scale radially, letter animation letter by letter, 3D objects against the camera with correct occlusion. Each draw is also shifted by a fraction of a pixel (antialiasing, so `supersample` now defaults to 1 from 4 samples), and in 3D moves the eye across the lens (depth of field, replacing the `dof` post pass while sampling) and shadow-casting lights across their area (soft shadows). The offsets follow one fixed sequence, so a frame always comes out the same. The default is unchanged: one sample, no shutter.

  The `motionBlur` effect is now its node's own shutter (`length` the angle, `alignment` the phase): a sampled export draws its subtree at those times instead of the velocity smear, which stays for the preview and one-sample exports. A 3D viewport's new `shutter` prop (degrees) does the same for 3D. A renderer that cannot average reports an `export:samples` issue and draws each frame once.

### Patch Changes

- Updated dependencies [2225dc9]
- Updated dependencies [e794395]
- Updated dependencies [47394d6]
- Updated dependencies [85524a4]
  - @motionscript/renderer@1.11.0
  - @motionscript/runtime@1.11.0

## 1.10.0

### Patch Changes

- Updated dependencies [b37f99e]
- Updated dependencies [b37f99e]
  - @motionscript/renderer@1.10.0
  - @motionscript/runtime@1.10.0

## 1.9.0

### Patch Changes

- @motionscript/renderer@1.9.0
- @motionscript/runtime@1.9.0

## 1.8.0

### Patch Changes

- Updated dependencies [cc30420]
- Updated dependencies [cc30420]
  - @motionscript/renderer@1.8.0
  - @motionscript/runtime@1.8.0

## 1.7.0

### Patch Changes

- Updated dependencies [851e12c]
- Updated dependencies [b1b1a91]
- Updated dependencies [ed74c07]
  - @motionscript/runtime@1.7.0
  - @motionscript/renderer@1.7.0

## 1.6.1

### Patch Changes

- @motionscript/runtime@1.6.1
- @motionscript/renderer@1.6.1

## 1.6.1-alpha.0

### Patch Changes

- @motionscript/runtime@1.6.1-alpha.0
- @motionscript/renderer@1.6.1-alpha.0

## 1.6.0

### Patch Changes

- @motionscript/runtime@1.6.0
- @motionscript/renderer@1.6.0

## 1.6.0-alpha.0

### Patch Changes

- @motionscript/runtime@1.6.0-alpha.0
- @motionscript/renderer@1.6.0-alpha.0

## 1.5.0

### Minor Changes

- 61372f1: A frame can be written as vector SVG. `player.svg()` (react), `StillRenderer.toSvg()` (browser) and the render context's `svg()` (core) return the frame last drawn, or only the nodes named in `nodes` with the viewBox fitted to them, as an SVG document of real shapes: rectangles, ellipses and paths with their fills, strokes, dashes, linear and radial gradients, image fills, clips, masks, boolean groups, opacity, blend modes, blurs and drop shadows. Text is written as glyph outlines (exact, the default) or, with `text: "text"`, as editable `<text>`. What has no vector form (a shader or procedural fill, an effect, a sweep gradient, a 3D view, a projective transform) is drawn by the renderer and embedded as an `<image>` of just that part; the result's `rasterized` says how many. Contexts that do not draw on the wgpu renderer return `undefined`.

### Patch Changes

- Updated dependencies [61372f1]
  - @motionscript/renderer@1.5.0
  - @motionscript/runtime@1.5.0

## 1.4.1

### Patch Changes

- 0ec492f: The playhead no longer jumps back and forth between the first frames when you press play before the audio device has started. A new `AudioContext` (a session's first play, or a resume that has not landed yet) reads the same time until its device runs. The ticker used to run on display time meanwhile and snap back to that time every 50 ms. It now holds where play started until the audio clock moves. An audio clock that stalls mid-run is waited for, never stepped back to.
  - @motionscript/runtime@1.4.1
  - @motionscript/renderer@1.4.1

## 1.4.1-alpha.0

### Patch Changes

- 0ec492f: The playhead no longer jumps back and forth between the first frames when you press play before the audio device has started. A new `AudioContext` (a session's first play, or a resume that has not landed yet) reads the same time until its device runs. The ticker used to run on display time meanwhile and snap back to that time every 50 ms. It now holds where play started until the audio clock moves. An audio clock that stalls mid-run is waited for, never stepped back to.
  - @motionscript/core@1.4.1-alpha.0
  - @motionscript/runtime@1.4.1-alpha.0
  - @motionscript/renderer@1.4.1-alpha.0

## 1.4.0

### Minor Changes

- c3c26c7: **Breaking:** pre-launch removal of deprecated and never-working API. These would take a major release by the repo's rules; they ship in a minor because the engine has not launched and has no outside users yet.

  - SkSL: a shader fill or effect whose `language` is not `"wgsl"` is no longer reported as SkSL. It still draws nothing, and is now a `missing` render issue (`fill:shader:<language>`, `effect:shader:<language>`) instead of a `shader` issue with feature `fill:shader-sksl` / `effect:shader-sksl`. The `shader` effect's `language` param lists only `"wgsl"`.
  - GLSL 3D shaders, which never drew: `ShaderMaterial3D`, the `Mat.shader({ vertex, fragment })` overload and the `shaderPass` post effect are gone, with their development warnings. A stored material of `type: "shader"` draws as a plain standard material and is reported as a `missing` issue (`3d:material:shader`); a stored pass of a type the renderer has no code for is skipped and reported as `3d:post:<type>`.
  - `@motionscript/core/experimental` is gone: import the factories, `Types` and modules from `@motionscript/sdk` (`Corners` is `Shapes.corners`, `TextStyle` is `Typeface`).
  - `toRenderIssue` is gone, and `CanvasRenderContext2D.takeRenderIssues()` returns `RenderIssue[]`: a backend reports typed issues only.
  - Validation and build no longer name pre-1.0 forms. A clip's `constants`, a project's `visualTracks`, `audioTracks`, `backgrounds`, `overlays`, `commands` and `constants`, and an audio node's `filters` are now ignored like any other field the format does not have; an `add`, `remove` or `variable` command gets the ordinary "has no command" error, without a hint.

  Migration: nothing runs on open, and no 1.x document draws differently: every removed input drew nothing before and draws nothing now. A host that keeps rows with a non-WGSL shader, a GLSL `shader` material or a `shaderPass` pass should port them to WGSL (`Mat.shader(source)`, `Post.shader(source)`) or drop them; a host that matched the `fill:shader-sksl` / `effect:shader-sksl` features should match `fill:shader:` / `effect:shader:` `missing` issues instead.

### Patch Changes

- Updated dependencies [c3c26c7]
  - @motionscript/renderer@1.4.0
  - @motionscript/runtime@1.4.0

## 1.4.0-alpha.0

### Minor Changes

- c3c26c7: **Breaking:** pre-launch removal of deprecated and never-working API. These would take a major release by the repo's rules; they ship in a minor because the engine has not launched and has no outside users yet.

  - SkSL: a shader fill or effect whose `language` is not `"wgsl"` is no longer reported as SkSL. It still draws nothing, and is now a `missing` render issue (`fill:shader:<language>`, `effect:shader:<language>`) instead of a `shader` issue with feature `fill:shader-sksl` / `effect:shader-sksl`. The `shader` effect's `language` param lists only `"wgsl"`.
  - GLSL 3D shaders, which never drew: `ShaderMaterial3D`, the `Mat.shader({ vertex, fragment })` overload and the `shaderPass` post effect are gone, with their development warnings. A stored material of `type: "shader"` draws as a plain standard material and is reported as a `missing` issue (`3d:material:shader`); a stored pass of a type the renderer has no code for is skipped and reported as `3d:post:<type>`.
  - `@motionscript/core/experimental` is gone: import the factories, `Types` and modules from `@motionscript/sdk` (`Corners` is `Shapes.corners`, `TextStyle` is `Typeface`).
  - `toRenderIssue` is gone, and `CanvasRenderContext2D.takeRenderIssues()` returns `RenderIssue[]`: a backend reports typed issues only.
  - Validation and build no longer name pre-1.0 forms. A clip's `constants`, a project's `visualTracks`, `audioTracks`, `backgrounds`, `overlays`, `commands` and `constants`, and an audio node's `filters` are now ignored like any other field the format does not have; an `add`, `remove` or `variable` command gets the ordinary "has no command" error, without a hint.

  Migration: nothing runs on open, and no 1.x document draws differently: every removed input drew nothing before and draws nothing now. A host that keeps rows with a non-WGSL shader, a GLSL `shader` material or a `shaderPass` pass should port them to WGSL (`Mat.shader(source)`, `Post.shader(source)`) or drop them; a host that matched the `fill:shader-sksl` / `effect:shader-sksl` features should match `fill:shader:` / `effect:shader:` `missing` issues instead.

### Patch Changes

- Updated dependencies [c3c26c7]
  - @motionscript/renderer@1.4.0-alpha.0
  - @motionscript/runtime@1.4.0-alpha.0

## 1.3.1

### Patch Changes

- @motionscript/renderer@1.3.1
- @motionscript/runtime@1.3.1

## 1.3.1-alpha.0

### Patch Changes

- Updated dependencies [2ef8ed0]
  - @motionscript/core@1.3.1-alpha.0
  - @motionscript/renderer@1.3.1-alpha.0
  - @motionscript/runtime@1.3.1-alpha.0

## 1.3.0

### Patch Changes

- @motionscript/renderer@1.3.0
- @motionscript/runtime@1.3.0

## 1.3.0-alpha.0

### Patch Changes

- @motionscript/renderer@1.3.0-alpha.0
- @motionscript/runtime@1.3.0-alpha.0

## 1.2.0

### Minor Changes

- 6713f61: Strokes draw with textured brushes: `stamp` (airbrush, pencil, chalk), `bristle`, `wash`, and `stretch` and `pattern` with an image. A `shader` brush is WGSL, `fn brush(in: BrushIn) -> vec4f`, in stroke coordinates: `validateShader("brush", …)` checks one and `WGSL_PRELUDE.brush` says what it can read.
- 1b62cfb: `childFramePoint` (`childFramePointAt`) says where a point on screen lands in the frame a node positions its children in, through every camera, turn and scale: the `x`/`y` of a node drawn or dropped there. `ShaderPreview` draws a WGSL brush as a stroke (`scope: "brush"`).
- 01b0c8d: 3D scenes can be lit by a picture. `environment` loads `.hdr`, `.exr` and image panoramas (`Env.image`) and cube faces (`Env.cube`), reflected at every roughness, with `rotation`, `background` and `blur`; a stage's `environment` fill works too.

  glTF models draw: `.glb` and `.gltf`, with their materials and maps, node animation, skins and morph targets posed at the time you give, cross-fading by weight, copies, replaced materials, and `Geo.model` for one mesh's geometry. meshopt and Draco files are unpacked, by decoders loaded when a file needs them.

  `Post.ssao`, `Post.dof` and `Post.outline` are applied. Each was recorded and drew nothing.

  `StorageAdapter.loadResource3D` is what a host's adapter implements to load a scene's panoramas and models; an asset loader (`LoaderFn`) is now handed the adapter.

- 01b0c8d: The renderer draws 3D written in WGSL: surfaces (with displacement that shadows follow), skies that light and are reflected, post passes and bloom in linear HDR, volumes and volumetric fog, generated textures and computed buffers, compute kernels, GPU particles (sorted, soft) and meshes, and simulations that are the same frame played, scrubbed or split across an export. `validateShader` takes their scopes and `WGSL_PRELUDE` says what each can call. A library (`noise`, `fbm`, `curl`, `fresnel`, `palette`, …) is there for every shader, 2D ones too.

  Normal, roughness, metalness, emission, ao and alpha maps draw. A WGSL fill reads each of its textures as `sample_<name>(uv)`, where only the first could be read. A 3D shader's problems name their node. `enable f16;` and `enable subgroups;` work where the GPU has them.

  A shader declaring a binding of its own ended the host process on the native renderer; it is now refused where it stands, and any other GPU error fails the frame that raised it.

- 2f15145: A 3D stage's air and surroundings say what they are. `fog` is `{ type: "distance" | "thick" | "volume" }` and `environment` is `{ type: "studio" | "image" | "shader" }` with intensity, rotation, background and blur; the fill lists they were still read as they did. `fogTo`, `environmentTo`, `exposureTo` and `postTo` move them, `post` passes blend one by one, and `shadows` takes a quality by name.

  Meshes take `toon`, `transmission`, `transmissionDepth`, `ior`, `tint`, `clearcoat`, `clearcoatRoughness` and `surface` (a WGSL surface as data), and `materialTo` moves their numbers and colours. `Model3D` takes one clip as `clip` and `clipTime`, moved by `playTo`.

  A manifest may list models and panoramas under `file`, read by `AssetCatalog.getFileMeta`.

  `ShaderPreview` draws 3D shaders (a surface, a sky, volumetric fog, a post pass), and the public `ShaderScope` names them.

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
  - @motionscript/runtime@1.2.0

## 1.2.0-alpha.1

### Minor Changes

- 2f15145: A 3D stage's air and surroundings say what they are. `fog` is `{ type: "distance" | "thick" | "volume" }` and `environment` is `{ type: "studio" | "image" | "shader" }` with intensity, rotation, background and blur; the fill lists they were still read as they did. `fogTo`, `environmentTo`, `exposureTo` and `postTo` move them, `post` passes blend one by one, and `shadows` takes a quality by name.

  Meshes take `toon`, `transmission`, `transmissionDepth`, `ior`, `tint`, `clearcoat`, `clearcoatRoughness` and `surface` (a WGSL surface as data), and `materialTo` moves their numbers and colours. `Model3D` takes one clip as `clip` and `clipTime`, moved by `playTo`.

  A manifest may list models and panoramas under `file`, read by `AssetCatalog.getFileMeta`.

  `ShaderPreview` draws 3D shaders (a surface, a sky, volumetric fog, a post pass), and the public `ShaderScope` names them.

### Patch Changes

- Updated dependencies [cc54a6a]
- Updated dependencies [2f15145]
  - @motionscript/renderer@1.2.0-alpha.1
  - @motionscript/runtime@1.2.0-alpha.1

## 1.2.0-alpha.0

### Minor Changes

- 6713f61: Strokes draw with textured brushes: `stamp` (airbrush, pencil, chalk), `bristle`, `wash`, and `stretch` and `pattern` with an image. A `shader` brush is WGSL, `fn brush(in: BrushIn) -> vec4f`, in stroke coordinates: `validateShader("brush", …)` checks one and `WGSL_PRELUDE.brush` says what it can read.
- 1b62cfb: `childFramePoint` (`childFramePointAt`) says where a point on screen lands in the frame a node positions its children in, through every camera, turn and scale: the `x`/`y` of a node drawn or dropped there. `ShaderPreview` draws a WGSL brush as a stroke (`scope: "brush"`).
- 01b0c8d: 3D scenes can be lit by a picture. `environment` loads `.hdr`, `.exr` and image panoramas (`Env.image`) and cube faces (`Env.cube`), reflected at every roughness, with `rotation`, `background` and `blur`; a stage's `environment` fill works too.

  glTF models draw: `.glb` and `.gltf`, with their materials and maps, node animation, skins and morph targets posed at the time you give, cross-fading by weight, copies, replaced materials, and `Geo.model` for one mesh's geometry. meshopt and Draco files are unpacked, by decoders loaded when a file needs them.

  `Post.ssao`, `Post.dof` and `Post.outline` are applied. Each was recorded and drew nothing.

  `StorageAdapter.loadResource3D` is what a host's adapter implements to load a scene's panoramas and models; an asset loader (`LoaderFn`) is now handed the adapter.

- 01b0c8d: The renderer draws 3D written in WGSL: surfaces (with displacement that shadows follow), skies that light and are reflected, post passes and bloom in linear HDR, volumes and volumetric fog, generated textures and computed buffers, compute kernels, GPU particles (sorted, soft) and meshes, and simulations that are the same frame played, scrubbed or split across an export. `validateShader` takes their scopes and `WGSL_PRELUDE` says what each can call. A library (`noise`, `fbm`, `curl`, `fresnel`, `palette`, …) is there for every shader, 2D ones too.

  Normal, roughness, metalness, emission, ao and alpha maps draw. A WGSL fill reads each of its textures as `sample_<name>(uv)`, where only the first could be read. A 3D shader's problems name their node. `enable f16;` and `enable subgroups;` work where the GPU has them.

  A shader declaring a binding of its own ended the host process on the native renderer; it is now refused where it stands, and any other GPU error fails the frame that raised it.

### Patch Changes

- Updated dependencies [fc45d70]
- Updated dependencies [6713f61]
- Updated dependencies [1b62cfb]
- Updated dependencies [01b0c8d]
- Updated dependencies [01b0c8d]
- Updated dependencies [965fb31]
  - @motionscript/renderer@1.2.0-alpha.0
  - @motionscript/runtime@1.2.0-alpha.0

## 1.1.0

### Minor Changes

- 404ba46: `@motionscript/server` gains what a host building a render service or a desktop export needs: `renderVideo` takes `frames` (one segment, silent, beginning on a key frame), `onProgress`, `signal` (rejects `ABORTED`), a per-render `manifest`, `quality` and `container: 'webm'` (VP9 and Opus); `renderVideoFile` writes the video to a path instead of returning it; `mixAudio` returns the timeline's audio alone as a WAV; `setManifest` and `registerNode` change an engine after it starts; and `createServerEngine` takes `project` (a loaded module, so esbuild is only loaded for an entry file), `dynamicNodes` and a `loadBytes` hook asked before files and the network. `@motionscript/runtime` adds `exportBitrate(quality, width, height, fps, codec)`, the bitrate a `'standard'` or `'high'` export encodes at on every platform, and `DEFAULT_KEY_FRAME_INTERVAL`, which the browser exporter now reads.
- 5060087: Server rendering without a browser, and the packages split by platform.

  - **`@motionscript/server` replaces `@motionscript/headless`.** It renders stills and video in its own process on the machine's GPU (Metal, Vulkan or DX12) through the renderer's native build, on Node 22+, Bun and Deno 2, and encodes video (and decodes video clips and audio) with the host's ffmpeg, found on `PATH` or given as `ffmpegPath`. A host without a GPU installs Mesa's Vulkan driver (`mesa-vulkan-drivers`) and sets `softwareRender` (lavapipe on Linux, WARP on Windows; macOS has none). Playwright and Chromium are gone, and with them `bundlePage`, the page bridge types (`Bridge`, `ScreenshotRequest`, `ExportRequest`, `ConcatRequest` and their results), the `headed` option and the `BRIDGE_TIMEOUT` and `BRIDGE_INCOMPATIBLE` codes. `onPageMessage` is now `onMessage`. `hardwareAcceleration` is accepted and ignored. It no longer depends on `@motionscript/browser`.
  - **`@motionscript/runtime` is new**: what every platform runs the same way, with no DOM, GPU or Node global of its own. The frame loop (`renderTimeline`, `drawFrameAt`, `NothingToDrawError`), export geometry and default bitrates (`exportGeometry`, `motionGraphicsBitrate`), the audio mixer (`mixAudio`, `mixTimelineAudio`, `encodeWav`, `AudioBusGraph`) and the split-export scheduler (`planChunks`, `runLanes`). `mixAudio` and `mixTimelineAudio` take the platform's audio context factory and byte source (`AudioPlatform`), and `mixTimelineAudio` its text-measuring renderer.
  - **`@motionscript/browser` is the web platform only.** It no longer exports `drawFrameAt`, `renderTimeline`, `exportGeometry`, `mixAudio`, `mixTimelineAudio` or `encodeWav`, nor `mixAudio`, `encodeWav`, `AudioBusGraph` and `DEFAULT_SAMPLE_RATE` from `/audio`: import them from `@motionscript/runtime`. It adds `webAudioPlatform`, the page's audio for runtime's mixer: `mixAudio(requests, duration, { ...webAudioPlatform })`. `NothingToDrawError` is still exported.
  - **`@motionscript/renderer` adds `createHostRenderer`**: the page's storage, adapter and backend over a renderer, text shaper, image decoders and video opener a host supplies. It no longer depends on mediabunny: `createWgpuRenderer` takes the platform's video opener as `videos` (required), `@motionscript/browser` passes mediabunny over WebCodecs, and a storage adapter without one rejects a video load. A server install no longer downloads mediabunny.
  - **`@motionscript/renderer-native` is new**: the renderer's native build as a Node-API addon (loaded by Node, Bun and Deno), exporting `NativeRenderer`, its prebuilt binary in a platform package npm picks (macOS arm64 and x64, Linux x64 and arm64 with glibc, Windows x64).

### Patch Changes

- Updated dependencies [6872853]
- Updated dependencies [dea5953]
- Updated dependencies [404ba46]
- Updated dependencies [5060087]
  - @motionscript/renderer@1.1.0
  - @motionscript/runtime@1.1.0

## 1.0.0

### Patch Changes

- Updated dependencies [b05007b]
  - @motionscript/core@1.0.0
  - @motionscript/renderer@1.0.0

## 0.6.0

### Patch Changes

- Updated dependencies [5c1a616]
  - @motionscript/renderer@0.6.0

## 0.5.2

### Patch Changes

- Updated dependencies [fac631e]
  - @motionscript/renderer@0.5.2

## 0.5.1

### Patch Changes

- @motionscript/renderer@0.5.1

## 0.5.0

### Patch Changes

- 750861c: A video the host holds no bytes for is read in ranges as its frames are asked for, instead of being downloaded whole before the first frame: `createWgpuRenderer` takes `localBytes` (the host's bytes or `null`, never the network), which `@motionscript/browser` points at its asset byte source. `isWgpuSupported` asks for an adapter once per page. Still renderers and screenshots encode `webp` as well as `png` and `jpeg`.
- Updated dependencies [48b5239]
- Updated dependencies [750861c]
  - @motionscript/renderer@0.5.0

## 0.4.1-alpha.1

### Patch Changes

- 750861c: A video the host holds no bytes for is read in ranges as its frames are asked for, instead of being downloaded whole before the first frame: `createWgpuRenderer` takes `localBytes` (the host's bytes or `null`, never the network), which `@motionscript/browser` points at its asset byte source. `isWgpuSupported` asks for an adapter once per page. Still renderers and screenshots encode `webp` as well as `png` and `jpeg`.
- Updated dependencies [750861c]
  - @motionscript/renderer@0.4.1-alpha.1

## 0.4.1-alpha.0

### Patch Changes

- Updated dependencies [48b5239]
- Updated dependencies [48b5239]
- Updated dependencies [eb66dc5]
- Updated dependencies [321ceb0]
  - @motionscript/core@0.4.1-alpha.0
  - @motionscript/renderer@0.4.1-alpha.0

## 0.4.0

### Patch Changes

- @motionscript/renderer@0.4.0

## 0.4.0-alpha.0

### Patch Changes

- @motionscript/renderer@0.4.0-alpha.0

## 0.3.0

### Patch Changes

- @motionscript/renderer@0.3.0

## 0.2.0

### Patch Changes

- e279864: **Breaking:** the deprecated shims and dead exports are gone. Core drops the `SceneDocument`, `SceneEffect`, `SceneTimeline`, `integrateSpeedToSceneTime` and `sourceTimeAtSceneElapsed` aliases, `Sound.sceneDurationFor`, the `Precomp*` aliases of the asset-timeline names, `ImageFilters` and `VideoFilters` (use `Adjustments` and `VideoAdjustments`), `PropertyMeta.withdrawn`, `AssetTimelineOptions.lifespans`, and the unused `opacity` and `blend` of per-shape descriptors (`ShapeState`). The `filters` prop of image and video fills is removed too: write the grade as `preset: { adjustments }`. Documents move to format 3, and opening one that carries `filters` on a media fill moves it into `preset.adjustments`. Also removed as unused: `sampleParam`, `IDENTITY_AFFINE3`, `neutralPreset`, `resolveMediaPreset`'s second argument, `paramAtDistance`, `arcPointFunction`, `segmentChord`, `isStyleOnlySegment`, `withTransformDescriptor`, `easeKey`, `isParentNode`, `AudioParams`, `ResolvedSoundProps`, `StarProps`, `RotatedBoxProps`, `ModelView3DProps` and `NumberNodeFormat`. In headless, `Semaphore`, `withDeadline`, `toRenderError` and `cleanPageErrorMessage` were internal and are deleted.

  Migration: a stored document needs nothing done to it. Opening a format 2 document moves a media fill's `filters` into `preset.adjustments` (dropped where `preset.adjustments` already states the grade), and saving it writes format 3. Code that named a removed export uses what it aliased: `Adjustments` for `ImageFilters`, `VideoAdjustments` for `VideoFilters`, and the asset-timeline names for the `Precomp*` aliases.

- e9db554: An asset is downloaded and decoded once while it is loading, however many ask for it: the weights of one font family share its files (each weight used to fetch the whole family), two draws of one image or video share one decode, and every session, still and export on a page shares one request per source (`loadAssetBytes`, which the audio mix now goes through as well). A load that fails is asked for again next time.
- Updated dependencies [1810e8a]
- Updated dependencies [5edc8b5]
- Updated dependencies [9024e08]
- Updated dependencies [6b89575]
- Updated dependencies [e279864]
- Updated dependencies [e9db554]
- Updated dependencies [e0283cc]
- Updated dependencies [7cd4e53]
- Updated dependencies [0b752d6]
- Updated dependencies [d67777c]
  - @motionscript/renderer@0.2.0

## 0.1.1-alpha.5

### Patch Changes

- Updated dependencies [5edc8b5]
- Updated dependencies [e0283cc]
- Updated dependencies [0b752d6]
  - @motionscript/renderer@0.1.1-alpha.5

## 0.1.1-alpha.4

### Patch Changes

- Updated dependencies [d67777c]
  - @motionscript/renderer@0.1.1-alpha.4

## 0.1.1-alpha.3

### Patch Changes

- @motionscript/renderer@0.1.1-alpha.3

## 0.1.1-alpha.2

### Patch Changes

- @motionscript/renderer@0.1.1-alpha.2

## 0.1.1-alpha.1

### Patch Changes

- Updated dependencies [1810e8a]
- Updated dependencies [9024e08]
  - @motionscript/renderer@0.1.1-alpha.1

## 0.1.1-alpha.0

### Patch Changes

- e279864: **Breaking:** the deprecated shims and dead exports are gone. Core drops the `SceneDocument`, `SceneEffect`, `SceneTimeline`, `integrateSpeedToSceneTime` and `sourceTimeAtSceneElapsed` aliases, `Sound.sceneDurationFor`, the `Precomp*` aliases of the asset-timeline names, `ImageFilters` and `VideoFilters` (use `Adjustments` and `VideoAdjustments`), `PropertyMeta.withdrawn`, `AssetTimelineOptions.lifespans`, and the unused `opacity` and `blend` of per-shape descriptors (`ShapeState`). The `filters` prop of image and video fills is removed too: write the grade as `preset: { adjustments }`. Documents move to format 3, and opening one that carries `filters` on a media fill moves it into `preset.adjustments`. Also removed as unused: `sampleParam`, `IDENTITY_AFFINE3`, `neutralPreset`, `resolveMediaPreset`'s second argument, `paramAtDistance`, `arcPointFunction`, `segmentChord`, `isStyleOnlySegment`, `withTransformDescriptor`, `easeKey`, `isParentNode`, `AudioParams`, `ResolvedSoundProps`, `StarProps`, `RotatedBoxProps`, `ModelView3DProps` and `NumberNodeFormat`. In headless, `Semaphore`, `withDeadline`, `toRenderError` and `cleanPageErrorMessage` were internal and are deleted.

  Migration: a stored document needs nothing done to it. Opening a format 2 document moves a media fill's `filters` into `preset.adjustments` (dropped where `preset.adjustments` already states the grade), and saving it writes format 3. Code that named a removed export uses what it aliased: `Adjustments` for `ImageFilters`, `VideoAdjustments` for `VideoFilters`, and the asset-timeline names for the `Precomp*` aliases.

- e9db554: An asset is downloaded and decoded once while it is loading, however many ask for it: the weights of one font family share its files (each weight used to fetch the whole family), two draws of one image or video share one decode, and every session, still and export on a page shares one request per source (`loadAssetBytes`, which the audio mix now goes through as well). A load that fails is asked for again next time.
- Updated dependencies [3630b74]
- Updated dependencies [1c43a37]
- Updated dependencies [6b89575]
- Updated dependencies [e279864]
- Updated dependencies [e279864]
- Updated dependencies [e9db554]
- Updated dependencies [7cd4e53]
  - @motionscript/core@0.1.1-alpha.0
  - @motionscript/renderer@0.1.1-alpha.0

## 0.1.0

### Patch Changes

- Updated dependencies [d2241c3]
- Updated dependencies [2026625]
  - @motionscript/renderer@0.1.0

## 0.1.0-alpha.10

### Patch Changes

- Updated dependencies [d2241c3]
- Updated dependencies [2026625]
  - @motionscript/renderer@0.1.0-alpha.10

## 0.1.0-alpha.9

### Patch Changes

- @motionscript/renderer@0.1.0-alpha.9

## 0.1.0-alpha.8

### Patch Changes

- @motionscript/renderer@0.1.0-alpha.8

## 0.1.0-alpha.7

### Patch Changes

- @motionscript/skia-render@0.1.0-alpha.7

## 0.1.0-alpha.6

### Minor Changes

- aa75a19: A source-string node default-exports a component, and is written with calls.

  - `Registry.addNodeFromSource`, `engine.registerNode(source)` and a string in `nodes` (browser and headless) take a script whose default export is a component (`export default component2d({ key: "…", … })`), not a class decorated with `@node(...)`.
  - `DynamicNodeConfig.jsxRuntime` is gone, and browser's default compiler reads TypeScript without JSX or decorators: a script with JSX fails to compile, and one that requires `@motionscript/sdk/jsx-runtime` fails to link. The CDN build no longer imports `@motionscript/core/jsx/jsx-runtime`, so an import map need not name it.

### Patch Changes

- @motionscript/skia-render@0.1.0-alpha.6

## 0.1.0-alpha.5

### Patch Changes

- da6f97a: An export's audio mix asks the host's byte source before the network.

  `mixAudio`, and so `exportVideo` and `mixTimelineAudio`, fetched every audio source from the network, while previews, stills and the rest of an export read bytes through `setAssetByteSource` first. A host holding a recording locally (one not yet uploaded, or with no network) exported silence or failed where the preview played. The source is now asked with the address the catalog resolves, as `WebStorageAdapter` does, and a `null` falls through to `fetch` as before.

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

- Updated dependencies
- Updated dependencies [da6f97a]
- Updated dependencies [1778355]
- Updated dependencies
  - @motionscript/skia-render@0.1.0-alpha.5

## 0.1.0-alpha.4

### Minor Changes

- 158723b: **Breaking:** the engine no longer has a "scene" in its document API. Its unit is a clip document on a project track, so the names that said "scene" now say what the thing is. This is a clean break: there are no aliases and no deprecated re-exports, so update the names below.

  | Before                                                   | After                        |
  | -------------------------------------------------------- | ---------------------------- |
  | `SceneDocument` (`StillDocument \| CompositionDocument`) | `VisualDocument`             |
  | `SceneTimeline`                                          | `ClipTimeline`               |
  | `SceneEffect` (the union of effects a node can carry)    | `NodeEffect`                 |
  | `integrateSpeedToSceneTime`                              | `integrateSpeedToClipTime`   |
  | `sourceTimeAtSceneElapsed`                               | `sourceTimeAtClipElapsed`    |
  | `Sound.sceneDurationFor`                                 | `Sound.clipDurationFor`      |
  | `AudioSink.syncTo(sceneTime)` (parameter name)           | `AudioSink.syncTo(clipTime)` |

  `ClipDocument` is now `VisualDocument | AudioDocument`, as before. The document types, the 3D `Scene3D` and its `scene3d` settings are unchanged: that is a 3D scene, not this.

  Two messages changed with the names: `assertValidDocument` now throws `Invalid clip document:` (was `Invalid scene document:`), and the JSX runtime's error for a value that is not a node class reads `JSX element must be a Node class`.

  The built-in `Canvas2D`, `Provider` and `ThemeProvider` moved from `nodes/scene/` to `nodes/root/` inside core. That directory was never an export path, so no import from the package changes.

- 8e9afad: One frame/time conversion and one `FrameSpec`, and fixes to browser playback and export.

  - Core exports `clipFrameToTime`, `clipTimeToFrame`, `frameSpecAtTime`, `FrameSpec` and `DEFAULT_OUTPUT`. The conversion is tolerant of float error: a time within a few ulps of a whole frame is that frame. The playback controller, `Session.seek`, track placement and the evaluator all use it. Before, `currentFrame` read one frame early for 2 to 6 percent of frames (frame 123 at 60 fps), so a document swap after `seek(123)` repainted frame 122, and `trackFrameCount` gained a frame when a length on a boundary landed an ulp high (4.15 s at 60 fps counted 250, not 249).
  - `FrameSpec` is declared once, in core, and re-exported by `@motionscript/browser` and `@motionscript/headless`; the browser's `DEFAULT_OUTPUT` and the React hook's fallback are core's defaults. The React playhead reads the frame the clock reports through the same conversion.
  - `WebTicker` no longer stalls a looping host: the end of a run is read again after listeners and tick callbacks have run, a final tick always fires, and a finished run pauses itself. `play` is synchronous, as `Ticker.play` is typed, so a `pause` or `seek` in the same turn works; a rejected `AudioContext.resume()` pauses and logs.
  - A supersampled export draws into a canvas that is a whole multiple of the output, so an odd-sized viewport is no longer stretched by about 1 percent.
  - `StillRenderer.toBytes`, `toBlob` and `toDataURL` throw before any frame has been drawn onto the surface, instead of encoding blank pixels.

### Patch Changes

- 997dd9e: A `Video` whose file holds no audio track is a silent video, not a failed load.

  - A `Video` declares its own sound for the same `src` as its picture. For a file with no audio track (a screen recording, say) the decode fails, and the asset manager reported `audio "…" could not be loaded: Unable to decode audio data`, which a host shows as its preview having stopped, and `mixAudio` rejected, which fails an export.
  - `AudioClip` and `AudioRequest` take `optional`, and `Video` declares its clips so. A source only optional requests want is silence when it cannot be fetched or decoded: the manager says nothing and `mixAudio` leaves those requests out and renders the rest.
  - A `sound` that names such a file is still a failure, reported once and rejecting the mix, because there the sound is the whole of what was asked for. That includes a request that starts wanting a source that had already failed quietly.
  - A source that failed quietly is kept across a document swap instead of being fetched whole again on every edit; one that was reported is still tried afresh.
  - `optional` is not part of a request's id.

- ada534c: Fixes across 3D, audio, asset loading, the session and the JSX runtime.

  - A string shader or post-effect uniform is a texture only when it looks like an asset path. A colour uniform such as `uTint: 'tomato'` made declaring the scene's assets throw `Image asset not found`.
  - `lookAt`, a camera's `target` and a light's `target` tween with `to()`. They had no tween, so a `to` moved the other props and left these where they started. An unset `target` tweens from the origin; an unset `lookAt` holds until the end, since "do not aim" has no midpoint.
  - A `Canvas3D` with no 3D children records an empty scene instead of a default camera and rig, so a viewport holding only 2D children skips the 3D pass and no longer creates a WebGL context.
  - A looping `Sound` repeats its trimmed region. `AudioRequest` carries the loop's `trimEnd`, a loop with a `trimEnd` and no cut runs open instead of playing once, and the live device and the offline mix set `loopStart` and `loopEnd` to the region (a seek into the middle of a loop is folded into it too), so the trim no longer wraps the whole buffer.
  - An audio curve's ease is part of its key. Every engine easing is an anonymous closure, so editing only an ease left the request unchanged and the device kept playing the old sound. Easings record a description, and the same ease built twice keys the same.
  - A failed audio fetch is caught, reported once, and not started again on every sync, instead of being an unhandled rejection. A layout-gated loader is no longer disposed and loaded again when the frame leaves its window.
  - `AssetNotLoadedError` names `assets.video(...)` for a video, `assets.loader(...)` for a loader and `declareAudio()` for audio.
  - `Engine.setManifest` reaches a live session's controller: a font or image added after open is known to clips already built, and tracks that failed for want of it are built again. `session.replace` keeps the `fps` and `viewport` the session was opened with instead of throwing on the document it is already playing.
  - The JSX automatic runtime keeps `key`: `<Rect key="card" />` lowers to `jsx(Rect, {}, "card")`, and `jsx` now takes the third argument.

- 55a3b69: A still, a screenshot or an export refuses a font family the manifest does not describe.

  - A text node naming a family with no manifest entry was shaped against the fallback face, with a console warning, and the frame was returned as if it were the document's. Described later, the same document draws differently, so a frame stored or encoded in the meantime was the wrong one. `StorageAdapter` now throws `AssetNotLoadedError` (`assetType: "font"`, `src` the family) for it when its `DecodePolicy` is `"exact"`, which every still, screenshot and export sets while it draws. Nothing is remembered of the refusal, so a renderer handed a manifest that describes the family loads it on the next render.
  - A preview is unchanged: an undescribed family draws in the fallback face, with the warning, until a manifest describes it. The warning is no longer printed for a still or an export, which now fail instead.
  - A text node that names no family at all is refused by `requireFontFamily`, as before.
  - `renderImage` and `renderVideo` in `@motionscript/headless` reject with the page's error for such a document, where they used to return a frame with no text in it.

- Updated dependencies [cd1c774]
- Updated dependencies [fb0ac65]
- Updated dependencies [217ae88]
- Updated dependencies [cd420db]
- Updated dependencies [848c40c]
- Updated dependencies [7f8b4d0]
  - @motionscript/skia-render@0.1.0-alpha.4

## 0.1.0-alpha.3

### Patch Changes

- 1f00320: 3D renders its settings from the first frame, and installs itself without relying on module side effects.

  - The first 3D frame of a session, and the first after an `antialias` change, drew without the scene's tone mapping, shadows or `studio` environment, because they were written before the renderer existed. The renderer is now made before a scene syncs, so the same scene gives the same pixels on every frame. `Canvas3DRendererHost` gains `prepare(three, { antialias })`, which the backend calls first, and a scene's settings go to the host its backend was built with rather than whichever one is registered.
  - After an `antialias` change, a `studio` environment kept a texture from the replaced renderer and metal drew dark on every later frame. The environment is now generated per renderer.
  - `@motionscript/browser` registered 3D when its root module was evaluated, while declaring `sideEffects: false`. A bundler honouring the flag, such as rolldown under Vite 8, could drop both calls, and `Canvas3D` then drew its 2D parts only, with no error. Every `WebRenderContext` now installs the WebGL renderer and core's three loader when it is built, so each engine session, still renderer and export carries 3D with it, and importing the package registers nothing.

- 47b6b7d: A curve on an `AudioBus` animates, over the bus's own span.

  - A curve in a bus's `filters` was resolved against a length of 0, so it held its first value: `AudioFilters.gain(fadeOut(1))` never faded, and a fade or `ramp` up from 0 silenced everything on the bus. It now runs over the bus's presence span, from its row's `startAt` to its `endAt`, or to its clip's end when nothing removes it, the way a sound's curve runs over the sound's. Every clip on the bus hears the same fade, wherever its own span falls.
  - A curve-valued bus `volume` was read as 1. It is now scheduled like a curve in `filters`.
  - A bus chain was built once per bus id and kept, so a later change to the bus's level, mute or filters was not heard for the life of the device, and the offline mix played every clip through whichever version of a bus it met first. A chain is now reused only for a bus that sounds the same, and the live device builds its bus chains again after each pause, so a curve lines up with wherever playback resumes.
  - The live device restarted a curve segment from its first value when it began playing partway through that segment. It now picks the segment up where it has got to, as the offline mix does.
  - `AudioBusStop` carries the bus's span as `startAt` and `endAt`, in the same seconds as the request that carries it, and `busStopKey` keys a stop by everything that changes its sound. `busPathOf` and `busPathTo` take the declaring `AudioScope` as a second argument, and `AudioBusGraph.inputFor` takes the time its start time falls at, in the stops' seconds, as a third.

- e2ce45c: A node compiled from source can use JSX and name its own variables freely.

  - The default compiler for a source-string node emitted classic `React.createElement` calls, so a script with JSX registered and then threw `React is not defined` the first time its constructor ran. It now compiles JSX with the automatic runtime and `@motionscript/sdk` as the import source, which links to `DynamicNodeConfig.jsxRuntime`. A script needs no pragma, and a `@jsxRuntime` or `@jsxImportSource` pragma in it still takes precedence.
  - A top-level `const`, `let` or `class` named like one of the globals a script is denied (`const frames = 30`, `let history = []`, `class Request {}`) failed with `SyntaxError: Identifier '…' has already been declared`. The script now runs in a scope of its own inside the one that denies those names, so its declaration shadows the denied global. Names it does not declare still read as `undefined`.

- 42e9217: A failed asset fetch fails instead of loading empty bytes. `WebStorageAdapter` read a response's body whatever its status, so a 404 for a font file reached the font manager, which registered nothing, and the family still counted as loaded: its text drew nothing, on every frame, and nothing reported it. A missing image or audio file failed later, in a decoder, with a message that never named the address. A response that is not OK now rejects the load with `Fetching "<url>" failed: HTTP <status>`, which reaches the host the way any failed load does: a seek, a still or an export rejects, and a prefetch logs it. Nothing is cached, so the next load tries again.

  - A font family registers once every one of its files has arrived, so a family missing a weight is not registered half-way and a retry does not register the rest a second time.
  - `mixAudio`, which mixes every export's soundtrack, checks the status the same way.
  - A render through `@motionscript/headless` of a document whose font is missing from `assetsDir` now fails naming the file, instead of drawing its text empty.

- 1c48469: Stills and exports render the frame, theme and scale they were asked for.

  - Overlapping `session.image()` calls each return their own frame. They shared one renderer, so every image held the last frame drawn; the engine's exporter now queues them.
  - `exportVideo` applies the document's `theme`, and takes a `theme` option for a document that carries none, as `exportScreenshot` and `StillRenderer` do. A themed document exported on its own drew its tokens black, or in whatever theme was last set globally. `renderTimeline` and `drawFrameAt` take the same `theme` and apply it themselves.
  - `RenderStillOptions.scale`, and so `session.image({ scale })`, applies to that call only. It used to become the renderer's scale, so the next call without one drew at it too.
  - An export rejects with `NothingToDrawError` at the first frame whose every track failed to build, the same error a still of that frame throws. It used to encode a black video and log nothing. The error is exported from both packages and carries the `frame` and each track's failure. A track that built is drawable even when one of its nodes failed to declare its assets or audio; a still used to refuse it.

- Updated dependencies [1f00320]
- Updated dependencies [979a467]
- Updated dependencies [1c48469]
  - @motionscript/skia-render@0.1.0-alpha.3

## 0.1.0-alpha.2

### Patch Changes

- @motionscript/skia-render@0.1.0-alpha.2

## 0.1.0-alpha.1

### Patch Changes

- @motionscript/skia-render@0.1.0-alpha.1

## 0.1.0-alpha.0

Initial release.
