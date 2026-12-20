# @motionscript/renderer

## 1.12.0

### Minor Changes

- dd026f5: 3D material layers. A standard or physical material takes `layers`, an ordered stack (index 0 on top, at most 8) painted over the base material: each layer changes the colour, roughness or metalness by an amount, where a region (`all`, `rim`, `facing`, `bottom`) and a pattern (`even`, `noise`, a `picture` whose luminance is the mask) agree, times its `strength`. Strength, amounts and colours tween with `materialTo`. A material without layers renders as it did. Scene stream v8.
- 5b87bb2: Sketch strokes keep what was drawn as they grow: a stroke's pressure is thinned walking forward, a brushed stroke is sampled at its profile's own stops and a fixed step rather than a share of its length, its pressure reads against its weight rather than its widest, and stamp prints are spaced and sized from the weight, so points added to the end never move the ink before them. A sketch point takes a fifth value, `tilt` (0 upright to 1 flat), which `BrushIn.tilt` carries and stamp brushes lay wider and fainter. A still sketch is laid out, painted and pathed once rather than every frame, and an expression walk passes arrays of numbers through untouched.
- 03973a6: A sphere's `radius` may be `[x, y, z]`, one radius per axis, which makes an ellipsoid; a number still gives a round sphere. Its normals and bounds follow the three radii (`evaluateEllipsoid`, `sphereRadii`).
- 44c8c44: **Breaking:** the theme belongs to the clip, not the process. `setTheme` is removed: each clip resolves colour names and text variants against its own `theme`, else its project's, so sessions, exports and stills with different themes can run interleaved in one process and each gets its own colours. Clip themes are honoured on every track of a project (before, only the project's theme was applied).

  `withTheme(theme, run)` runs synchronous work with a theme in scope (it throws for a `run` that returns a promise), `themeScope(tokens)` prepares `ThemeTokens` once, `activeTheme()` reads the scope in force (`NO_THEME` outside any), and `parseColor` and `getTypographyPreset` take a scope as an optional last argument. `ClipInstance` takes the project theme as a fourth argument and exposes its `theme` and `run(body)`. `resolveEffectColors` parses an effect list's colours for a renderer that packs them after the frame is recorded.

  Migration: stored documents need no change. A host that called `setTheme` puts the theme on the project or clip, or wraps synchronous work in `withTheme`.

## 1.11.0

### Minor Changes

- e794395: 3D materials gain sheen, anisotropy, iridescence, displacement, procedural noise and triplanar projection. On a mesh node: `sheen` (a colour) and `sheenRoughness`; `anisotropy`, `anisotropyRotation` and `anisotropyMap`; `iridescence`, `iridescenceIOR`, `iridescenceThicknessMin`, `iridescenceThicknessMax` and `iridescenceThicknessMap`; `displacementMap`, `displacementScale` and `displacementBias`. `Mat.physical` draws its existing `sheen*`, `anisotropy*` and `iridescence*` fields (until now reported unsupported) and takes `anisotropyMap` and `iridescenceThicknessMap`; displacement is drawn on every lit material, after skinning and morphs, with shadows that follow. Base colour, `roughnessMap`, `normalMap` and `displacementMap` take a noise texture, `{ noise: "fbm" | "ridged" | "turbulence" | "cells", scale?, octaves?, seed?, colors? }` (new type `NoiseTexture3D`, guard `isNoiseTexture3D`), computed on the GPU in the mesh's own space, and an image texture takes `projection: "triplanar"` with `triplanarSharpness` to ignore UVs. glTF files read `KHR_materials_sheen`, `KHR_materials_anisotropy` and `KHR_materials_iridescence`. The scene stream is version 6.
- 47394d6: 3D reflections. A flat standard or physical surface takes `mirror` (0 to 1) and reflects the scene in its plane, blurred by its roughness and faded by Fresnel and, with `mirrorFade`, by height above it; one mirror plane a scene. `Post.ssr()` (`{ type: 'ssr' }`) gives every other glossy surface screen-space reflections, falling back to the environment off screen. Scenes that use neither cost what they did.
- 85524a4: Exports can average subframes. A new `sampling` option (`{ samples, shutter, shutterAngle }`) on `session.export`, `session.image`, `exportVideo`, stills, the server's `renderVideo`/`renderImage`, and the CLI's `render`/`still` (`--samples`, `--shutter <degrees>`) draws each frame `samples` times and averages the draws in linear light. With `shutter` on, each draw is at its own time across `shutterAngle` degrees of the frame (default 180, 16 samples), so motion blurs along its real path: rotation into arcs, scale radially, letter animation letter by letter, 3D objects against the camera with correct occlusion. Each draw is also shifted by a fraction of a pixel (antialiasing, so `supersample` now defaults to 1 from 4 samples), and in 3D moves the eye across the lens (depth of field, replacing the `dof` post pass while sampling) and shadow-casting lights across their area (soft shadows). The offsets follow one fixed sequence, so a frame always comes out the same. The default is unchanged: one sample, no shutter.

  The `motionBlur` effect is now its node's own shutter (`length` the angle, `alignment` the phase): a sampled export draws its subtree at those times instead of the velocity smear, which stays for the preview and one-sample exports. A 3D viewport's new `shutter` prop (degrees) does the same for 3D. A renderer that cannot average reports an `export:samples` issue and draws each frame once.

### Patch Changes

- 2225dc9: Fixes a crash of the Windows native renderer (`mesh.wgsl changed under a hook`) on any 3D material written in WGSL (`material: { type: "surface", source, language: "wgsl" }`, what `Mat.shader` builds) and on 3D outlines: a still, a render or an export of such a scene failed on Windows only. The published Windows build compiled its shaders in with Windows line endings, which the code that hooks an author's functions into the mesh shader did not match. The hooks now read either line ending, and the repository checks shader sources out with `\n` on every platform.

## 1.10.0

### Minor Changes

- b37f99e: Letters stretch, skew and tilt: a letter pose takes `scaleX`/`scaleY` (on top of `scale`), `skewX`/`skewY` in degrees, and `rotationX`/`rotationY` in degrees (a turn in depth, as a node's own, in perspective from five ems away), about the letter's centre, in `letters`, Stagger in, Stagger out and Animate letters. Animate letters also takes a `style` (any of a run's fields: font, size, weight, style, letter spacing, decoration, fill, stroke, shadow) and tweens the letters it picks into it as one more run, so a size or weight sets the line again as styling the letters by hand does. A text run takes a `shadow`, cast by its letters alone, and a `Text`'s own shadow now draws on the WebGPU renderer, which dropped it. `Text` gains `change`, which retypes the text into a new string (`mode: "fade"` fades the part that differs out and the new part in instead), and `Code` gains `change`, which edits the listing into new code; the range and append commands stay.
- b37f99e: Every 2D node takes `scaleX` and `scaleY`, a stretch along its own axes on top of `scale`, so a squash and stretch distorts what is drawn (fill, stroke, text) without a new layout. The outline, picking and `global` follow it; `global` and the box a host reads gain `scaleX`/`scaleY`, the on-screen size of one unit along each of the node's axes. `scaleTo` also takes `scaleX` and `scaleY`. On a stretched node a thin stroke is no longer snapped to whole pixels, and pictures are sampled for the longer axis.

## 1.9.0

## 1.8.0

### Minor Changes

- cc30420: Letters move on their own. `Text` takes `letters`, one pose per letter (`x`, `y`, `scale`, `rotation`, `opacity`, `blur`; `x`, `y` and `blur` in ems of the type size), which the renderer draws per glyph without laying the text out again. `staggerIn` and `staggerOut` move the letters or words in or out one after another from one pose (`by`, `order`, `seed`, `spread`; a blur rise by default), and `animateLetters` moves the letters some ranges cover. Every node with children gains `staggerChildrenIn` and `staggerChildrenOut`, which cascade its children the same way in any `flow`, with `order`s that follow a grid or where freeform children stand. Every 2D node gains `blur`, in pixels. The schedule is public for a component's own cascades: `staggerRanks`, `staggerSchedule`, `staggerProgress`, `STAGGER_ORDERS` and `letterOps`.
- cc30420: **Breaking:** `richtext` (`RichText`) is gone, folded into `Text`, whose `runs` style stretches of one string. `RichTextProps`, `TextSpan`, `Graphics2D.richText` and `textOps.flatten` go with it, `RichText` from `@motionscript/sdk/v1` too. By the repo's rules this takes a major release; it ships in a minor because the engine has not launched and has no outside users yet.

  Migration: documents now carry format 2, and a saved format-1 document migrates on load: each `richtext` row becomes a `text` row, its `spans` flattened into `text` and `runs`, and a command's `spans` argument on it is dropped. Code that built a `RichText` builds a `Text` with `runs` instead.

## 1.7.0

### Patch Changes

- b1b1a91: A shape inside a `Graphics2D` takes its own `opacity` (0 to 1), multiplied into every fill and stroke painted on it: `.rect({ …, opacity: 0.5 }).fill(…)`. It was ignored. Shapes of different opacities in one surface are painted one opacity at a time; `Graphics2D.opacity()` still dims the whole drawing as one layer.
- ed74c07: An effect written by hand with only some of its fields, such as `{ "type": "glow" }` or `{ "type": "grain", "amount": 0.1 }`, takes the defaults of the rest as `Effects.glow()` does. It passed `check` and then failed every frame with "Cannot read properties of undefined (reading 'length')".

## 1.6.1

## 1.6.1-alpha.0

## 1.6.0

## 1.6.0-alpha.0

## 1.5.0

### Minor Changes

- 61372f1: A frame can be written as vector SVG. `player.svg()` (react), `StillRenderer.toSvg()` (browser) and the render context's `svg()` (core) return the frame last drawn, or only the nodes named in `nodes` with the viewBox fitted to them, as an SVG document of real shapes: rectangles, ellipses and paths with their fills, strokes, dashes, linear and radial gradients, image fills, clips, masks, boolean groups, opacity, blend modes, blurs and drop shadows. Text is written as glyph outlines (exact, the default) or, with `text: "text"`, as editable `<text>`. What has no vector form (a shader or procedural fill, an effect, a sweep gradient, a 3D view, a projective transform) is drawn by the renderer and embedded as an `<image>` of just that part; the result's `rasterized` says how many. Contexts that do not draw on the wgpu renderer return `undefined`.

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

### Minor Changes

- fc45d70: A stroke's `profile` and its outline brushes draw: variable width with caps, joins and dashes, `nib`, `rough`, and vector artwork (`stretch`, `pattern`, `scatter`), or a scattered image. Static ones are built once.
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

- 965fb31: A stroke can vary in width and be drawn with a brush. `profile` sets how thick it is along its path (a preset, a list of widths or stops that ease without overshooting), and `brush` (`Brushes.nib`, `rough`, `stretch`, `pattern`, `scatter`, `stamp`, `bristle`, `wash`, `shader`) sets how the band is drawn. Both tween, and a brush's images are declared with the stroke's fills. Shader packs gain a `brush` scope for `Brushes.shader(pack, ...)`.

  A new `sketch` node holds a freehand drawing: named pens, and strokes through points with pressure, drawn as smooth paths whose width follows the pressure, revealed by ink length or recorded time, with erasers that cut what was drawn before.

### Patch Changes

- cc54a6a: A session in the browser answers `getTextLayout` again, so an editor can place a caret in the text it draws.

## 1.2.0-alpha.1

### Minor Changes

- 2f15145: A 3D stage's air and surroundings say what they are. `fog` is `{ type: "distance" | "thick" | "volume" }` and `environment` is `{ type: "studio" | "image" | "shader" }` with intensity, rotation, background and blur; the fill lists they were still read as they did. `fogTo`, `environmentTo`, `exposureTo` and `postTo` move them, `post` passes blend one by one, and `shadows` takes a quality by name.

  Meshes take `toon`, `transmission`, `transmissionDepth`, `ior`, `tint`, `clearcoat`, `clearcoatRoughness` and `surface` (a WGSL surface as data), and `materialTo` moves their numbers and colours. `Model3D` takes one clip as `clip` and `clipTime`, moved by `playTo`.

  A manifest may list models and panoramas under `file`, read by `AssetCatalog.getFileMeta`.

  `ShaderPreview` draws 3D shaders (a surface, a sky, volumetric fog, a post pass), and the public `ShaderScope` names them.

### Patch Changes

- cc54a6a: A session in the browser answers `getTextLayout` again, so an editor can place a caret in the text it draws.

## 1.2.0-alpha.0

### Minor Changes

- fc45d70: A stroke's `profile` and its outline brushes draw: variable width with caps, joins and dashes, `nib`, `rough`, and vector artwork (`stretch`, `pattern`, `scatter`), or a scattered image. Static ones are built once.
- 6713f61: Strokes draw with textured brushes: `stamp` (airbrush, pencil, chalk), `bristle`, `wash`, and `stretch` and `pattern` with an image. A `shader` brush is WGSL, `fn brush(in: BrushIn) -> vec4f`, in stroke coordinates: `validateShader("brush", …)` checks one and `WGSL_PRELUDE.brush` says what it can read.
- 1b62cfb: `childFramePoint` (`childFramePointAt`) says where a point on screen lands in the frame a node positions its children in, through every camera, turn and scale: the `x`/`y` of a node drawn or dropped there. `ShaderPreview` draws a WGSL brush as a stroke (`scope: "brush"`).
- 01b0c8d: 3D scenes can be lit by a picture. `environment` loads `.hdr`, `.exr` and image panoramas (`Env.image`) and cube faces (`Env.cube`), reflected at every roughness, with `rotation`, `background` and `blur`; a stage's `environment` fill works too.

  glTF models draw: `.glb` and `.gltf`, with their materials and maps, node animation, skins and morph targets posed at the time you give, cross-fading by weight, copies, replaced materials, and `Geo.model` for one mesh's geometry. meshopt and Draco files are unpacked, by decoders loaded when a file needs them.

  `Post.ssao`, `Post.dof` and `Post.outline` are applied. Each was recorded and drew nothing.

  `StorageAdapter.loadResource3D` is what a host's adapter implements to load a scene's panoramas and models; an asset loader (`LoaderFn`) is now handed the adapter.

- 01b0c8d: The renderer draws 3D written in WGSL: surfaces (with displacement that shadows follow), skies that light and are reflected, post passes and bloom in linear HDR, volumes and volumetric fog, generated textures and computed buffers, compute kernels, GPU particles (sorted, soft) and meshes, and simulations that are the same frame played, scrubbed or split across an export. `validateShader` takes their scopes and `WGSL_PRELUDE` says what each can call. A library (`noise`, `fbm`, `curl`, `fresnel`, `palette`, …) is there for every shader, 2D ones too.

  Normal, roughness, metalness, emission, ao and alpha maps draw. A WGSL fill reads each of its textures as `sample_<name>(uv)`, where only the first could be read. A 3D shader's problems name their node. `enable f16;` and `enable subgroups;` work where the GPU has them.

  A shader declaring a binding of its own ended the host process on the native renderer; it is now refused where it stands, and any other GPU error fails the frame that raised it.

- 965fb31: A stroke can vary in width and be drawn with a brush. `profile` sets how thick it is along its path (a preset, a list of widths or stops that ease without overshooting), and `brush` (`Brushes.nib`, `rough`, `stretch`, `pattern`, `scatter`, `stamp`, `bristle`, `wash`, `shader`) sets how the band is drawn. Both tween, and a brush's images are declared with the stroke's fills. Shader packs gain a `brush` scope for `Brushes.shader(pack, ...)`.

  A new `sketch` node holds a freehand drawing: named pens, and strokes through points with pressure, drawn as smooth paths whose width follows the pressure, revealed by ink length or recorded time, with erasers that cut what was drawn before.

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

## 1.0.0

### Patch Changes

- Updated dependencies [b05007b]
  - @motionscript/core@1.0.0

## 0.6.0

### Patch Changes

- 5c1a616: Video fills play. While playing, the renderer decoded no video frames at all, so a video showed the frame it was paused on (or nothing) for the whole play; pausing then decoded every frame the play had asked for at once, each with a decoder of its own starting from the previous key frame, which could freeze the page. Each video is now read off one forward decode stream: consecutive frames cost one decode each (a 720p clip with a key frame every five seconds exports about 3.5 times faster), a step back or a jump past a key frame opens a new stream there, and while playing a few frames ahead of the playhead stay decoded. Pausing settles the frame left on screen.

- 46cd4a0: A wrapped `parallax` layer shows no faint line where its copies meet. The renderer paints a tiled child (`paintTiled`) by drawing it once into a surface sized to whole pixels and filling the box with that surface repeating, so no two antialiased edges blend at a seam.

## 0.5.2

### Patch Changes

- fac631e: The renderer no longer fills GPU memory during playback. A 3D map taken from a surface that redraws every frame (a textured globe, for one) is rebuilt into the same texture instead of a new one each frame, and every texture and buffer the renderer replaces or forgets (3D maps, a 3D scene's targets and grown buffers, a removed 3D scene, evicted distance fields, readbacks, a grown clip atlas) is destroyed at once. In the browser, a dropped texture is only freed when its JS object is garbage-collected, so a long play could grow VRAM by gigabytes until the GPU process died and the device was lost ("A valid external Instance reference no longer exists").

## 0.5.1

## 0.5.0

### Patch Changes

- 48b5239: The WebGPU renderer draws extrusions. Core's new `evaluateExtrude` turns an `extrude` geometry into vertex buffers the way three's `ExtrudeGeometry` shapes it: the outline in the XY plane, a contour inside another a hole, curves flattened into `segments` steps, walls creased at sharp corners and smooth round curves, and an optional bevel rounding both rims. The renderer writes that buffer and sends it once while it stays the same. An extrusion also has bounds now, so an editor can box it.
- 750861c: A video the host holds no bytes for is read in ranges as its frames are asked for, instead of being downloaded whole before the first frame: `createWgpuRenderer` takes `localBytes` (the host's bytes or `null`, never the network), which `@motionscript/browser` points at its asset byte source. `isWgpuSupported` asks for an adapter once per page. Still renderers and screenshots encode `webp` as well as `png` and `jpeg`.

## 0.4.1-alpha.1

### Patch Changes

- 750861c: A video the host holds no bytes for is read in ranges as its frames are asked for, instead of being downloaded whole before the first frame: `createWgpuRenderer` takes `localBytes` (the host's bytes or `null`, never the network), which `@motionscript/browser` points at its asset byte source. `isWgpuSupported` asks for an adapter once per page. Still renderers and screenshots encode `webp` as well as `png` and `jpeg`.

## 0.4.1-alpha.0

### Patch Changes

- 48b5239: The WebGPU renderer draws extrusions. Core's new `evaluateExtrude` turns an `extrude` geometry into vertex buffers the way three's `ExtrudeGeometry` shapes it: the outline in the XY plane, a contour inside another a hole, curves flattened into `segments` steps, walls creased at sharp corners and smooth round curves, and an optional bevel rounding both rims. The renderer writes that buffer and sends it once while it stays the same. An extrusion also has bounds now, so an editor can box it.
- Updated dependencies [48b5239]
- Updated dependencies [48b5239]
- Updated dependencies [eb66dc5]
- Updated dependencies [321ceb0]
  - @motionscript/core@0.4.1-alpha.0

## 0.4.0

## 0.4.0-alpha.0

## 0.3.0

## 0.2.0

### Patch Changes

- 1810e8a: **Breaking:** the charts are rebuilt around one `style` entry, and the kit gains a radar and a radial chart.

  - **One look entry.** Every chart's `theme` (and its `DEFAULT_*_THEME`, `resolve*Theme`, `lerp*Theme`) is gone, along with `showLegend` and the bar chart's `showValues`. Each chart has `style: Types.style("chart", …)` instead, with fields grouped as colours (`palette`, `foreground`, `muted`, `background`), text (`fontFamily`, `fontSize`, `fontWeight`), grid (`horizontalGrid`, `verticalGrid` and `axisStroke` on a line or bar chart, `gridStroke` and `spokeStroke` on a radar, all strokes, so weight, colour, dash and caps come with them and an empty one draws nothing), marks, labels and legend (`legend`: bottom, top, right or none; `swatch`: square, circle or line). A chart takes only the fields it draws, and one style dresses any chart. `CHART_STYLE_PRESETS` (midnight, paper, ember, neon, ocean, sunset, pastel, mono) are partial looks to spread in; `to({ style })` tweens a restyle.
  - **Line and area are one chart.** `lineChart` draws curves `smooth` (monotone, never overshooting), `linear` or `step`, optional dots, and `style.area` of `none`, `solid` or `gradient` under each line. `stack` is `none`, `stacked` or `percent`. Up to twelve categorical or dated samples each get a tick.
  - **Bars.** `barChart` takes `orientation` (`vertical` or `horizontal`) and `stack` (`none`, `stacked` or `percent`; replaces `stacked`). Negative values grow from zero, only a stack's outer end is rounded, and `style.values` puts figures at the `end` of a bar or `inside` it.
  - **Pie.** `style.innerRadius` makes a donut; `sliceGap`, `sliceRadius` and `labelPlacement` (`inside`, `outside`, `none`) are style fields.
  - **New: `radarChart`.** One spoke per row, one polygon per series, a `polygon` or `circle` grid, with `enter` and the series commands.
  - **A line is a stroke, an area is a fill.** A radial's `track` is a fill (empty for none). There is no grid width, dash, axis-line, spoke or track switch, and no `gridColor`. A series' `label` is optional: the legend shows `label || field`.
  - **New: `radialChart`.** One ring per row, swept by `value / max` over `style.sweep` degrees from `style.startAngle`, with tracks, round caps, ring labels, a centre summary, `enter`, `selectRing`, `clearSelection` and `revealCenter`.
  - **The kit** draws no plot border by default, puts each legend swatch before its caption, and moves `HorizontalAxis`, the polar helpers (`kit/polar`) and `PieLegend` behind the kit barrel, so a copied chart reaches only the kit. Removed from `./kit`: `ChartBorder`, `CHART_PALETTE`, `DEFAULT_PLOT_AREA`, `PlotAreaConfig`, `DEFAULT_SERIES_COLORS` (use `CHART_PALETTE_DEFAULT`), `DEFAULT_SERIES_STROKES`, `DEFAULT_SERIES_FILLS`, `LegendTheme`, and the theme helpers `resolveAxisConfig`, `lerpAxisConfig`, `resolvePlotArea`, `lerpPlotArea`, `resolveLegendConfig`, `lerpLegendConfig`, `resolveSeriesStrokes`, `lerpSeriesStrokes`, `resolveSeriesFills`, `lerpSeriesFills`, `resolveSeriesStroke` and `resolveSeriesFill` (a chart's colours come from `seriesFill`/`paletteFill` over its style).

  The renderer's path and paint cache keys no longer collide for shapes mirrored through the origin, which drew two symmetric grid rules as one.

  Migration: nothing converts a stored chart. A document row's `theme`, `showLegend`, `showValues` and `stacked` are dropped on open and the chart draws in the default style; a host with stored charts rewrites them: `theme` → a `style` partial (series colours to `palette`, text colours to `foreground`/`muted`), `showLegend: false` → `style.legend: "none"`, `showValues: true` → `style.values: "end"`, `stacked: true` → `stack: "stacked"`, `gridColor`/`gridWidth`/`gridDashed` → `horizontalGrid`/`verticalGrid` (or `gridStroke` on a radar), `grid: "vertical"` → `verticalGrid` on and `horizontalGrid: []`, `axisLine` → `axisStroke`, `spokes: false` → `spokeStroke: []`, a radial's `track: false` → `track: []`, and a pie's `labelPlacement` → `style.labelPlacement` (`leader` is now `outside`).

- 5edc8b5: - **A conic gradient's `startAngle` rotates it.** The seam (the first stop) sits `startAngle` degrees clockwise from the box's three o'clock and the ramp runs a full turn from there. It used to stay at three o'clock, with the angles before `startAngle` clamped to the first stop and the ramp squeezed into what was left of the turn.
- 9024e08: 3D depth is reversed Z, and a perspective camera whose `far` is derived gets an infinite far plane, so thin parts a few thousandths apart (a plate on a face, lettering on a token, beams inside a slab) no longer stripe through each other at a distance. A material's `polygonOffset` now applies (it was dropped). The 3D scene stream is version 4.
- 6b89575: The renderer's prewarm now also builds the drawing pipelines for the canvas format, so their shader compile overlaps a host's start-up instead of delaying its first frame.
- e279864: A 3D scene's surface and image textures stay their own across frames. A frame's image ids are given out in the order they are met, so when a scene's set of textures changed size (a token appearing, a plane entering) the scene's id moved on and its old id became a surface, while the renderer kept the old scene and drew it into that surface: a texture showed a picture of the whole scene, and sampling the target being drawn raised a WebGPU validation error. The renderer now drops a scene whose id becomes something else, and binds every image and surface a scene uses to the current frame's id on every sync.
- e9db554: An asset is downloaded and decoded once while it is loading, however many ask for it: the weights of one font family share its files (each weight used to fetch the whole family), two draws of one image or video share one decode, and every session, still and export on a page shares one request per source (`loadAssetBytes`, which the audio mix now goes through as well). A load that fails is asked for again next time.
- e0283cc: - **Large, detailed paths scale smoothly.** A `scaleTo` on a map of tens of thousands of points keeps its outlines: one made only of lines is built once for every scale, a curved one built for a larger scale also serves smaller ones, and reaching a new power of two of scale builds only the bands the shader reads. In a 120k-point test map, CPU time per scaling frame went from 42 ms to under 1 ms.
  - **Thin strokes keep their authored width** unless they run round the renderer's own rect or ellipse, or along horizontal and vertical lines only. Those still sit on whole device pixels; any other stroke glides while scaling, where it used to step between 1 and 2 px. A stroke thinner than a device pixel fades with its coverage, where it used to draw 1 px wide.
  - When the geometry cache is full it evicts the least recently used outlines, where it used to drop everything and rebuild the frame.
  - `stats()` reports `banded`, the band sets built in the last frame.
- 7cd4e53: A Text with a Write On reveal (`start`/`end` short of the whole string) or styled `runs` drew nothing at all: the renderer ignored the text's pieces while core left their painting to them. Each piece now draws with its own fill and stroke, the unrevealed characters held in place but clear, so a Write On types the text on character by character.
- 0b752d6: - **A 3D texture's `anisotropy` is drawn**: above 1 the sampler filters anisotropically, rounded up to 4x, 8x or 16x (the most WebGPU allows), so a texture seen at a glancing angle stays sharp instead of blurring. It needs linear filters; a `nearest` texture ignores it. It was accepted and never applied before.
- d67777c: A shape with a drop shadow, tipped in perspective until part of it nears the eye, no longer fails the frame with "Invalid CommandBuffer". The shadow's blur was measured at the shape's largest magnification (up to 1000×), which grew its layer past the GPU's texture limit. A tilted shape's drop shadow, and a tilted group's `dropShadow` filter, now take their blur and offset from where the shape is seen. No blur, filter or effect layer reaches further past the visible area than a texture can hold.

## 0.1.1-alpha.5

### Patch Changes

- 5edc8b5: - **A conic gradient's `startAngle` rotates it.** The seam (the first stop) sits `startAngle` degrees clockwise from the box's three o'clock and the ramp runs a full turn from there. It used to stay at three o'clock, with the angles before `startAngle` clamped to the first stop and the ramp squeezed into what was left of the turn.
- e0283cc: - **Large, detailed paths scale smoothly.** A `scaleTo` on a map of tens of thousands of points keeps its outlines: one made only of lines is built once for every scale, a curved one built for a larger scale also serves smaller ones, and reaching a new power of two of scale builds only the bands the shader reads. In a 120k-point test map, CPU time per scaling frame went from 42 ms to under 1 ms.
  - **Thin strokes keep their authored width** unless they run round the renderer's own rect or ellipse, or along horizontal and vertical lines only. Those still sit on whole device pixels; any other stroke glides while scaling, where it used to step between 1 and 2 px. A stroke thinner than a device pixel fades with its coverage, where it used to draw 1 px wide.
  - When the geometry cache is full it evicts the least recently used outlines, where it used to drop everything and rebuild the frame.
  - `stats()` reports `banded`, the band sets built in the last frame.
- 0b752d6: - **A 3D texture's `anisotropy` is drawn**: above 1 the sampler filters anisotropically, rounded up to 4x, 8x or 16x (the most WebGPU allows), so a texture seen at a glancing angle stays sharp instead of blurring. It needs linear filters; a `nearest` texture ignores it. It was accepted and never applied before.

## 0.1.1-alpha.4

### Patch Changes

- d67777c: A shape with a drop shadow, tipped in perspective until part of it nears the eye, no longer fails the frame with "Invalid CommandBuffer". The shadow's blur was measured at the shape's largest magnification (up to 1000×), which grew its layer past the GPU's texture limit. A tilted shape's drop shadow, and a tilted group's `dropShadow` filter, now take their blur and offset from where the shape is seen. No blur, filter or effect layer reaches further past the visible area than a texture can hold.

## 0.1.1-alpha.3

## 0.1.1-alpha.2

## 0.1.1-alpha.1

### Patch Changes

- 1810e8a: **Breaking:** the charts are rebuilt around one `style` entry, and the kit gains a radar and a radial chart.

  - **One look entry.** Every chart's `theme` (and its `DEFAULT_*_THEME`, `resolve*Theme`, `lerp*Theme`) is gone, along with `showLegend` and the bar chart's `showValues`. Each chart has `style: Types.style("chart", …)` instead, with fields grouped as colours (`palette`, `foreground`, `muted`, `background`), text (`fontFamily`, `fontSize`, `fontWeight`), grid (`horizontalGrid`, `verticalGrid` and `axisStroke` on a line or bar chart, `gridStroke` and `spokeStroke` on a radar, all strokes, so weight, colour, dash and caps come with them and an empty one draws nothing), marks, labels and legend (`legend`: bottom, top, right or none; `swatch`: square, circle or line). A chart takes only the fields it draws, and one style dresses any chart. `CHART_STYLE_PRESETS` (midnight, paper, ember, neon, ocean, sunset, pastel, mono) are partial looks to spread in; `to({ style })` tweens a restyle.
  - **Line and area are one chart.** `lineChart` draws curves `smooth` (monotone, never overshooting), `linear` or `step`, optional dots, and `style.area` of `none`, `solid` or `gradient` under each line. `stack` is `none`, `stacked` or `percent`. Up to twelve categorical or dated samples each get a tick.
  - **Bars.** `barChart` takes `orientation` (`vertical` or `horizontal`) and `stack` (`none`, `stacked` or `percent`; replaces `stacked`). Negative values grow from zero, only a stack's outer end is rounded, and `style.values` puts figures at the `end` of a bar or `inside` it.
  - **Pie.** `style.innerRadius` makes a donut; `sliceGap`, `sliceRadius` and `labelPlacement` (`inside`, `outside`, `none`) are style fields.
  - **New: `radarChart`.** One spoke per row, one polygon per series, a `polygon` or `circle` grid, with `enter` and the series commands.
  - **A line is a stroke, an area is a fill.** A radial's `track` is a fill (empty for none). There is no grid width, dash, axis-line, spoke or track switch, and no `gridColor`. A series' `label` is optional: the legend shows `label || field`.
  - **New: `radialChart`.** One ring per row, swept by `value / max` over `style.sweep` degrees from `style.startAngle`, with tracks, round caps, ring labels, a centre summary, `enter`, `selectRing`, `clearSelection` and `revealCenter`.
  - **The kit** draws no plot border by default, puts each legend swatch before its caption, and moves `HorizontalAxis`, the polar helpers (`kit/polar`) and `PieLegend` behind the kit barrel, so a copied chart reaches only the kit. Removed from `./kit`: `ChartBorder`, `CHART_PALETTE`, `DEFAULT_PLOT_AREA`, `PlotAreaConfig`, `DEFAULT_SERIES_COLORS` (use `CHART_PALETTE_DEFAULT`), `DEFAULT_SERIES_STROKES`, `DEFAULT_SERIES_FILLS`, `LegendTheme`, and the theme helpers `resolveAxisConfig`, `lerpAxisConfig`, `resolvePlotArea`, `lerpPlotArea`, `resolveLegendConfig`, `lerpLegendConfig`, `resolveSeriesStrokes`, `lerpSeriesStrokes`, `resolveSeriesFills`, `lerpSeriesFills`, `resolveSeriesStroke` and `resolveSeriesFill` (a chart's colours come from `seriesFill`/`paletteFill` over its style).

  The renderer's path and paint cache keys no longer collide for shapes mirrored through the origin, which drew two symmetric grid rules as one.

  Migration: nothing converts a stored chart. A document row's `theme`, `showLegend`, `showValues` and `stacked` are dropped on open and the chart draws in the default style; a host with stored charts rewrites them: `theme` → a `style` partial (series colours to `palette`, text colours to `foreground`/`muted`), `showLegend: false` → `style.legend: "none"`, `showValues: true` → `style.values: "end"`, `stacked: true` → `stack: "stacked"`, `gridColor`/`gridWidth`/`gridDashed` → `horizontalGrid`/`verticalGrid` (or `gridStroke` on a radar), `grid: "vertical"` → `verticalGrid` on and `horizontalGrid: []`, `axisLine` → `axisStroke`, `spokes: false` → `spokeStroke: []`, a radial's `track: false` → `track: []`, and a pie's `labelPlacement` → `style.labelPlacement` (`leader` is now `outside`).

- 9024e08: 3D depth is reversed Z, and a perspective camera whose `far` is derived gets an infinite far plane, so thin parts a few thousandths apart (a plate on a face, lettering on a token, beams inside a slab) no longer stripe through each other at a distance. A material's `polygonOffset` now applies (it was dropped). The 3D scene stream is version 4.

## 0.1.1-alpha.0

### Patch Changes

- 6b89575: The renderer's prewarm now also builds the drawing pipelines for the canvas format, so their shader compile overlaps a host's start-up instead of delaying its first frame.
- e279864: A 3D scene's surface and image textures stay their own across frames. A frame's image ids are given out in the order they are met, so when a scene's set of textures changed size (a token appearing, a plane entering) the scene's id moved on and its old id became a surface, while the renderer kept the old scene and drew it into that surface: a texture showed a picture of the whole scene, and sampling the target being drawn raised a WebGPU validation error. The renderer now drops a scene whose id becomes something else, and binds every image and surface a scene uses to the current frame's id on every sync.
- e9db554: An asset is downloaded and decoded once while it is loading, however many ask for it: the weights of one font family share its files (each weight used to fetch the whole family), two draws of one image or video share one decode, and every session, still and export on a page shares one request per source (`loadAssetBytes`, which the audio mix now goes through as well). A load that fails is asked for again next time.
- 7cd4e53: A Text with a Write On reveal (`start`/`end` short of the whole string) or styled `runs` drew nothing at all: the renderer ignored the text's pieces while core left their painting to them. Each piece now draws with its own fill and stroke, the unrevealed characters held in place but clear, so a Write On types the text on character by character.
- Updated dependencies [3630b74]
- Updated dependencies [1c43a37]
- Updated dependencies [e279864]
  - @motionscript/core@0.1.1-alpha.0

## 0.1.0

### Patch Changes

- d2241c3: Drawing is faster with the same output: rects and ellipses build their outlines without going through an SVG path string, arcs convert without allocating, and a colour string already parsed is not parsed again (until the theme changes). On a scene of 10,000 ellipses a frame the renderer's per-frame work drops by about 15%.
- 2026625: Plain rects and ellipses (a solid fill without a shadow, or a solid, undashed stroke round a rect or a circle) now draw as the renderer's own shapes instead of as paths: a scene of many small moving shapes renders over twice as fast. Their antialiased edges come out marginally different (a few levels on edge pixels, nothing visible at normal size); interiors and axis-aligned edges are unchanged.

## 0.1.0-alpha.10

### Patch Changes

- d2241c3: Drawing is faster with the same output: rects and ellipses build their outlines without going through an SVG path string, arcs convert without allocating, and a colour string already parsed is not parsed again (until the theme changes). On a scene of 10,000 ellipses a frame the renderer's per-frame work drops by about 15%.
- 2026625: Plain rects and ellipses (a solid fill without a shadow, or a solid, undashed stroke round a rect or a circle) now draw as the renderer's own shapes instead of as paths: a scene of many small moving shapes renders over twice as fast. Their antialiased edges come out marginally different (a few levels on edge pixels, nothing visible at normal size); interiors and axis-aligned edges are unchanged.

## 0.1.0-alpha.9

## 0.1.0-alpha.8
