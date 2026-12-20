# @motionscript/renderer-native

## 1.12.0

## 1.11.0

### Minor Changes

- 85524a4: Exports can average subframes. A new `sampling` option (`{ samples, shutter, shutterAngle }`) on `session.export`, `session.image`, `exportVideo`, stills, the server's `renderVideo`/`renderImage`, and the CLI's `render`/`still` (`--samples`, `--shutter <degrees>`) draws each frame `samples` times and averages the draws in linear light. With `shutter` on, each draw is at its own time across `shutterAngle` degrees of the frame (default 180, 16 samples), so motion blurs along its real path: rotation into arcs, scale radially, letter animation letter by letter, 3D objects against the camera with correct occlusion. Each draw is also shifted by a fraction of a pixel (antialiasing, so `supersample` now defaults to 1 from 4 samples), and in 3D moves the eye across the lens (depth of field, replacing the `dof` post pass while sampling) and shadow-casting lights across their area (soft shadows). The offsets follow one fixed sequence, so a frame always comes out the same. The default is unchanged: one sample, no shutter.

  The `motionBlur` effect is now its node's own shutter (`length` the angle, `alignment` the phase): a sampled export draws its subtree at those times instead of the velocity smear, which stays for the preview and one-sample exports. A 3D viewport's new `shutter` prop (degrees) does the same for 3D. A renderer that cannot average reports an `export:samples` issue and draws each frame once.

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

### Minor Changes

- 6713f61: Strokes draw with textured brushes: `stamp` (airbrush, pencil, chalk), `bristle`, `wash`, and `stretch` and `pattern` with an image. A `shader` brush is WGSL, `fn brush(in: BrushIn) -> vec4f`, in stroke coordinates: `validateShader("brush", …)` checks one and `WGSL_PRELUDE.brush` says what it can read.
- 01b0c8d: 3D scenes can be lit by a picture. `environment` loads `.hdr`, `.exr` and image panoramas (`Env.image`) and cube faces (`Env.cube`), reflected at every roughness, with `rotation`, `background` and `blur`; a stage's `environment` fill works too.

  glTF models draw: `.glb` and `.gltf`, with their materials and maps, node animation, skins and morph targets posed at the time you give, cross-fading by weight, copies, replaced materials, and `Geo.model` for one mesh's geometry. meshopt and Draco files are unpacked, by decoders loaded when a file needs them.

  `Post.ssao`, `Post.dof` and `Post.outline` are applied. Each was recorded and drew nothing.

  `StorageAdapter.loadResource3D` is what a host's adapter implements to load a scene's panoramas and models; an asset loader (`LoaderFn`) is now handed the adapter.

- 01b0c8d: The renderer draws 3D written in WGSL: surfaces (with displacement that shadows follow), skies that light and are reflected, post passes and bloom in linear HDR, volumes and volumetric fog, generated textures and computed buffers, compute kernels, GPU particles (sorted, soft) and meshes, and simulations that are the same frame played, scrubbed or split across an export. `validateShader` takes their scopes and `WGSL_PRELUDE` says what each can call. A library (`noise`, `fbm`, `curl`, `fresnel`, `palette`, …) is there for every shader, 2D ones too.

  Normal, roughness, metalness, emission, ao and alpha maps draw. A WGSL fill reads each of its textures as `sample_<name>(uv)`, where only the first could be read. A 3D shader's problems name their node. `enable f16;` and `enable subgroups;` work where the GPU has them.

  A shader declaring a binding of its own ended the host process on the native renderer; it is now refused where it stands, and any other GPU error fails the frame that raised it.

## 1.2.0-alpha.1

## 1.2.0-alpha.0

### Minor Changes

- 6713f61: Strokes draw with textured brushes: `stamp` (airbrush, pencil, chalk), `bristle`, `wash`, and `stretch` and `pattern` with an image. A `shader` brush is WGSL, `fn brush(in: BrushIn) -> vec4f`, in stroke coordinates: `validateShader("brush", …)` checks one and `WGSL_PRELUDE.brush` says what it can read.
- 01b0c8d: 3D scenes can be lit by a picture. `environment` loads `.hdr`, `.exr` and image panoramas (`Env.image`) and cube faces (`Env.cube`), reflected at every roughness, with `rotation`, `background` and `blur`; a stage's `environment` fill works too.

  glTF models draw: `.glb` and `.gltf`, with their materials and maps, node animation, skins and morph targets posed at the time you give, cross-fading by weight, copies, replaced materials, and `Geo.model` for one mesh's geometry. meshopt and Draco files are unpacked, by decoders loaded when a file needs them.

  `Post.ssao`, `Post.dof` and `Post.outline` are applied. Each was recorded and drew nothing.

  `StorageAdapter.loadResource3D` is what a host's adapter implements to load a scene's panoramas and models; an asset loader (`LoaderFn`) is now handed the adapter.

- 01b0c8d: The renderer draws 3D written in WGSL: surfaces (with displacement that shadows follow), skies that light and are reflected, post passes and bloom in linear HDR, volumes and volumetric fog, generated textures and computed buffers, compute kernels, GPU particles (sorted, soft) and meshes, and simulations that are the same frame played, scrubbed or split across an export. `validateShader` takes their scopes and `WGSL_PRELUDE` says what each can call. A library (`noise`, `fbm`, `curl`, `fresnel`, `palette`, …) is there for every shader, 2D ones too.

  Normal, roughness, metalness, emission, ao and alpha maps draw. A WGSL fill reads each of its textures as `sample_<name>(uv)`, where only the first could be read. A 3D shader's problems name their node. `enable f16;` and `enable subgroups;` work where the GPU has them.

  A shader declaring a binding of its own ended the host process on the native renderer; it is now refused where it stands, and any other GPU error fails the frame that raised it.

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
