# @motionscript/docs

## 1.12.0

## 1.11.0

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

## 1.3.0

## 1.3.0-alpha.0

## 1.2.0

### Minor Changes

- 01b0c8d: 3D scenes can be lit by a picture. `environment` loads `.hdr`, `.exr` and image panoramas (`Env.image`) and cube faces (`Env.cube`), reflected at every roughness, with `rotation`, `background` and `blur`; a stage's `environment` fill works too.

  glTF models draw: `.glb` and `.gltf`, with their materials and maps, node animation, skins and morph targets posed at the time you give, cross-fading by weight, copies, replaced materials, and `Geo.model` for one mesh's geometry. meshopt and Draco files are unpacked, by decoders loaded when a file needs them.

  `Post.ssao`, `Post.dof` and `Post.outline` are applied. Each was recorded and drew nothing.

  `StorageAdapter.loadResource3D` is what a host's adapter implements to load a scene's panoramas and models; an asset loader (`LoaderFn`) is now handed the adapter.

- d66b935: 3D can be written in WGSL. `Mat.shader(source, { uniforms, textures, buffers })` is a surface of your own (`fn surface`, `fn shade`, `fn vertex`), with `mirror` and `reach`; `Env.shader` is a sky, `Fog.volume` the air, `Post.shader` a pass in linear HDR beside `Post.bloom`, and `Mat.volume` with `Graphics3D.volume` a box of lit smoke. `Tex.shader` and `Buf.compute` compute a texture or a buffer on the GPU, `Gpu.program` runs compute kernels over buffers and grids you name, and `Gpu.sim` is a simulation a scene can be scrubbed through: its state depends on the document and the time alone, and a tweened uniform is read at each step's own time (`Scene3D.sims()`). `Graphics3D.particles` and `Geo.gpu` draw from those buffers. `Env.studio`, `Fog.linear` and `Fog.exp` build the plain settings.

  A shader's clock is its node's seconds into its span, recorded with the scene, so it is the same however a frame is reached. `Canvas3D` loads what its `post` passes read; a viewport of your own passes its state as the third argument of `View3D.load`.

  `Mat.shader({ vertex, fragment })` and the `shaderPass` post pass, which took GLSL and never drew, are deprecated. They still open, and warn once in development.

- 2f15145: A 3D stage's air and surroundings say what they are. `fog` is `{ type: "distance" | "thick" | "volume" }` and `environment` is `{ type: "studio" | "image" | "shader" }` with intensity, rotation, background and blur; the fill lists they were still read as they did. `fogTo`, `environmentTo`, `exposureTo` and `postTo` move them, `post` passes blend one by one, and `shadows` takes a quality by name.

  Meshes take `toon`, `transmission`, `transmissionDepth`, `ior`, `tint`, `clearcoat`, `clearcoatRoughness` and `surface` (a WGSL surface as data), and `materialTo` moves their numbers and colours. `Model3D` takes one clip as `clip` and `clipTime`, moved by `playTo`.

  A manifest may list models and panoramas under `file`, read by `AssetCatalog.getFileMeta`.

  `ShaderPreview` draws 3D shaders (a surface, a sky, volumetric fog, a post pass), and the public `ShaderScope` names them.

## 1.2.0-alpha.1

### Minor Changes

- 2f15145: A 3D stage's air and surroundings say what they are. `fog` is `{ type: "distance" | "thick" | "volume" }` and `environment` is `{ type: "studio" | "image" | "shader" }` with intensity, rotation, background and blur; the fill lists they were still read as they did. `fogTo`, `environmentTo`, `exposureTo` and `postTo` move them, `post` passes blend one by one, and `shadows` takes a quality by name.

  Meshes take `toon`, `transmission`, `transmissionDepth`, `ior`, `tint`, `clearcoat`, `clearcoatRoughness` and `surface` (a WGSL surface as data), and `materialTo` moves their numbers and colours. `Model3D` takes one clip as `clip` and `clipTime`, moved by `playTo`.

  A manifest may list models and panoramas under `file`, read by `AssetCatalog.getFileMeta`.

  `ShaderPreview` draws 3D shaders (a surface, a sky, volumetric fog, a post pass), and the public `ShaderScope` names them.

## 1.2.0-alpha.0

### Minor Changes

- 01b0c8d: 3D scenes can be lit by a picture. `environment` loads `.hdr`, `.exr` and image panoramas (`Env.image`) and cube faces (`Env.cube`), reflected at every roughness, with `rotation`, `background` and `blur`; a stage's `environment` fill works too.

  glTF models draw: `.glb` and `.gltf`, with their materials and maps, node animation, skins and morph targets posed at the time you give, cross-fading by weight, copies, replaced materials, and `Geo.model` for one mesh's geometry. meshopt and Draco files are unpacked, by decoders loaded when a file needs them.

  `Post.ssao`, `Post.dof` and `Post.outline` are applied. Each was recorded and drew nothing.

  `StorageAdapter.loadResource3D` is what a host's adapter implements to load a scene's panoramas and models; an asset loader (`LoaderFn`) is now handed the adapter.

- d66b935: 3D can be written in WGSL. `Mat.shader(source, { uniforms, textures, buffers })` is a surface of your own (`fn surface`, `fn shade`, `fn vertex`), with `mirror` and `reach`; `Env.shader` is a sky, `Fog.volume` the air, `Post.shader` a pass in linear HDR beside `Post.bloom`, and `Mat.volume` with `Graphics3D.volume` a box of lit smoke. `Tex.shader` and `Buf.compute` compute a texture or a buffer on the GPU, `Gpu.program` runs compute kernels over buffers and grids you name, and `Gpu.sim` is a simulation a scene can be scrubbed through: its state depends on the document and the time alone, and a tweened uniform is read at each step's own time (`Scene3D.sims()`). `Graphics3D.particles` and `Geo.gpu` draw from those buffers. `Env.studio`, `Fog.linear` and `Fog.exp` build the plain settings.

  A shader's clock is its node's seconds into its span, recorded with the scene, so it is the same however a frame is reached. `Canvas3D` loads what its `post` passes read; a viewport of your own passes its state as the third argument of `View3D.load`.

  `Mat.shader({ vertex, fragment })` and the `shaderPass` post pass, which took GLSL and never drew, are deprecated. They still open, and warn once in development.

## 1.1.0

## 1.0.0

## 0.6.0

## 0.5.2

## 0.5.1

### Patch Changes

- 75fac7e: `@motionscript/docs` is released with the engine: the documentation pages (MDX) for each version, which the docs site renders at the version it pins. Each page is edited in `packages/docs/content` in this repository.
