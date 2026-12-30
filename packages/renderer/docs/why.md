# Why

Decisions that shaped this code, with what was ruled out. Each section is one decision; add one when a choice is not obvious from the code.

## A host with no browser drives the page's own storage, adapter and backend

Status: experimental (2026-11-30)

### Context

`@motionscript/server` renders from Node. The renderer now builds natively (`@motionscript/renderer-native`), so a Node host can draw without a page, but everything that turns a scene into renderer calls (the storage adapter, the adapter's render context, `WgpuBackend`) lives here in TypeScript.

### Decision

`createHostRenderer` runs that same code over what the host hands in: a surface with the WASM `Renderer`'s methods (the addon's `NativeRenderer`), a text shaper (its `MsText`), image decoders returning premultiplied pixels (`RgbaImage`), and a byte loader. The storage adapter takes its decoders and shaper as options (`ImageDecoder`, `createShaper`; the browser's `createImageBitmap` and the WASM `MsText` by default), and `HostRenderContext` is the native-export context generalised: the export's recorder is one surface, a native renderer another. It loads no WASM. A second, Node-only adapter and context were ruled out: they would drift from the page's, and pixel parity between a preview and a server render is the point.

### Consequences

- An effect's aux texture (a LUT, the `ascii` atlas) goes up as pixels where there is no `OffscreenCanvas`.
- The `ascii` effect still rasterises its atlas through canvas 2D, so it does not draw in Node.
- Video clips go the same way: the storage adapter's `VideoOpener`, handed in by the platform (browser's is mediabunny over WebCodecs, in `@motionscript/browser`, so a server never installs mediabunny), yields `ReaderSample`s, and `VideoReader` keeps its one-stream, look-ahead logic whoever decodes. A Node host decodes with ffmpeg.

## A host process can replay the renderer's call stream natively

Status: experimental (2026-11-11)

### Context

A desktop host's exports encode through WebCodecs behind the browser's one GPU process. One window managed about 200 fps at 1080p, and more windows were slower. The renderer is Rust, so it can also draw natively, in a process whose encoder the host controls.

### Decision

The page keeps running the frame loop, the adapter and the backend. Only the WASM `Renderer` is swapped for a recorder (`web/src/native/`), and `exportVideoNative` streams the delta protocol and the resource calls to a host transport. On the other side, `ms-renderer` built with `native` replays the stream into the same scene code on a native wgpu device (`src/replay.rs` over `src/native.rs`) and hands back only begin, frame, audio and end. Rendering each frame into its own target, converting and encoding it are the host's, so the engine names no encoder. Serialising the adapter's `Doc` was ruled out: it resends every node every frame, and its decoder would be a second one. So was running the engine outside the page: it would need DOM-free decode, fonts and node compilation.

### Consequences

- The native renderer draws 1080p (from 2× supersampled 4K) at 1,450–1,800 fps, and the result matches the WebCodecs file at 46–49 dB PSNR on the e2e scenes: the host's encoder sets the export's speed.
- The stream format lives in two places, `recorder.ts` and `replay.rs`; `replay.rs`'s tests read `recorder.ts` and fail when the op numbers or the version drift apart.
- `ms-renderer` builds natively only under `native`, which turns on wgpu's Metal, Vulkan and DX12 backends (each compiles only on its own platform). The WASM build is unchanged.
- `NativeRenderer` and the WASM `Renderer` are thin front ends over one `CoreRenderer` (`src/core_renderer.rs`). They differ only in where images come from (pixels or browser image sources), what they draw into (a texture view or the canvas), and how a readback is awaited (a blocking poll or a promise).

## Plain rects and ellipses draw as the renderer's own shapes

Status: accepted (2026-11-10), widened 2026-12-30

### Context

The adapter turned every shape into a path. A scene drawing many small moving rects or ellipses then defined a new path for each one, every frame, and the renderer took each one in.

On 10,000 ellipses a frame (1080p, a desktop GPU) that was about 87 ms of CPU, almost all of it in the adapter and the path upload. The renderer already draws rects, rounded rects and ellipses itself, as SDF primitives (`DESIGN.md` §4.2), but the adapter never used them.

### Decision

A rect or ellipse the primitive draws exactly is sent as a rect or ellipse node (`ShapeOut.native`, `fillNative` and `strokeNative` in `web/src/adapter/context.ts`). That means:
- an unscaled, untrimmed rect, with rounded or square corners within half its shorter side;
- or a whole ellipse;
- filled with solids, images and gradients, or outlined with a solid;
- turned or not, though an image or gradient does not turn with its shape, so a turned one keeps those as a path;
- no shadow on a fill, and no dash on a stroke;
- alone in its paint, or apart from the others in it (see below).

A stroke only goes native round a rect (a square corner needs a miter join) or a circle. An ellipse's offset outline is not an ellipse. Everything else stays a path, as before.

### Consequences

- The same scene takes about 35 ms of CPU, and the adapter's share drops from ~86 to ~31 ms.
- Edge pixels change: the primitive's coverage is analytic, the path's is its flattened outline. In the e2e catalog:
  - 46 of 108 frames move;
  - at most 0.83% of a frame's pixels, by at most 50 levels;
  - interiors and axis-aligned edges are unchanged;
  - nothing visible at 5–8× zoom;
  - the lane passes within its thresholds, so its baselines were not re-recorded.
- Small shapes move most: on 2–5 px dots nearly every pixel is an edge, and about 7.5% of such a frame changes by ~13 levels on average.
- Turned shapes, images and gradients joined on 2026-12-30, compared with the same shapes drawn eight times larger and averaged down. 500 turned boxes are off by 0.5 levels (root mean square) where the path route was off by 3.1, nearly all of it at rounded corners, whose flattened outline cuts them short. 10,000 of them take about a sixth of the time.
- Several under one paint joined the same day, where no pixel holds two of them. As one outline, 24 bars across a 1080p canvas cost every pixel between them: 0.37 ms of GPU time, against 0.06 as bars. Closer than 2 device px they stay one outline, since two soft edges in a pixel would add up differently.
- An image or gradient is measured from the box's own corner, so a wall of equal tiles showing the same photo shares one paint.
- Widening the native route further (shadows have the renderer's closed-form rrect shadow) changes more edges, and needs the same comparison: exact per-pixel, against the path route, not the e2e lane's tolerance.

## Stay on CanvasKit (Ganesh, WebGL) and SkSL

Status: superseded by [WebGPU is the only renderer; CanvasKit, SkSL and three.js are removed](#webgpu-is-the-only-renderer-canvaskit-sksl-and-threejs-are-removed) (evaluated 2026-10-10). CanvasKit, SkSL and three.js are removed; WebGPU through the wgpu renderer is the only backend. Kept as the record of why Graphite was not pursued.

### Context

Moving the CanvasKit build to Skia Graphite on Dawn (WebGPU), and shader fills and effects to WGSL, was evaluated read-only: nothing was built or measured on this engine.

- The only public Graphite-on-CanvasKit work found is a two-commit patch repository over a Skia branch. Its authors benchmarked it themselves (CPU time of draw plus flush over many rounded rects) at 1.8x slower in Chrome and 3-4x slower in Safari, and removed the backend. Skia upstream dropped Dawn from CanvasKit in M118 and has no CanvasKit Graphite work planned.
- The renderer has no performance budget and no benchmarks, so there is no baseline to compare against.
- Graphite accepts only SkSL and transpiles it to WGSL itself. Raw WGSL would need a separate pipeline plus a cross-API copy, would lose `uniform shader` children, and would lose the Node/CPU raster path.

What a Graphite backend would break in this engine:

- `SkiaRenderContext` keeps a persistent surface from `MakeWebGLCanvasSurface`; Graphite needs a fresh surface per frame over the swapchain texture.
- `makeImageSnapshot` of the main surface mid-frame (backdrop effects) returns null on swapchain textures.
- `makeImageFromTextureSource` / `updateTextureFromSource` (images, video frames, `Canvas3D` upload in `packages/browser/src/storage-adapter.ts`) are compiled out under the WebGPU patch.
- `snapshotPixels` / `readPixels` are synchronous; Graphite readback is async only.
- Video export is already zero-readback (mediabunny `CanvasSource`), the one path that would need no new interop.

A custom Rust/wgpu rasterizer behind core's `RenderContext2D` seam was also estimated (months to a demo, 6-9 to an opt-in backend, 12+ to a default replacement; the e2e catalog would re-baseline every scene at its 0.1% changed-pixel threshold). No evidence suggests it is faster by default; the available gains are design gains (bounded offscreens, caching static layers, instancing, zero-copy video and 3D), most of which are possible inside Skia.

### Decision

Stay on CanvasKit with the Ganesh WebGL backend and keep SkSL as the shader language.

### Consequences

- The cheaper speedup to try first: three effect paths in `packages/skia-render/src/render-context.ts` (`silhouetteMask`, `blurredCopy`, `openForegroundCapture`) allocate a full-surface offscreen per effect per frame regardless of node size. Probe frame time first, then bound them.
- Do not restart this investigation.

### Revisit when

Upstream Skia ships CanvasKit Graphite, or a frame-time spike (CPU draw plus flush versus plus `gl.finish` on this engine, then a Graphite micro-scene) shows a GPU-side win.

## User shaders are WGSL; SkSL loads but does not draw

Status: accepted (2026-11-02). Supersedes the shader half of [Stay on CanvasKit (Ganesh, WebGL) and SkSL](#stay-on-canvaskit-ganesh-webgl-and-sksl); amended by [WebGPU is the only renderer; CanvasKit, SkSL and three.js are removed](#webgpu-is-the-only-renderer-canvaskit-sksl-and-threejs-are-removed), which removed SkSL from core and CanvasKit altogether. Amended 2026-12-04: no 1.x engine writes `language: "sksl"`, so the SkSL path went too, and a shader in any language but WGSL is an ordinary `missing` render issue.

### Context

Shader fills and shader effects were SkSL, compiled by CanvasKit. The wgpu renderer has no SkSL compiler, and there is no maintained SkSL→WGSL translator outside Skia itself. Keeping SkSL would mean shipping a translator (or CanvasKit) for the sake of one feature.

### Decision

- User shaders are written in WGSL against a small contract (`packages/renderer/DESIGN.md` §6.3): a fill defines `fn fill(in: FillIn) -> vec4f`, an effect `fn effect(in: EffectIn) -> vec4f`; uniforms are the author's `struct Params`, read as `u`; an effect reads its input with `sample_src`. The renderer validates with naga in its WASM, reflects `Params`, compiles pipelines asynchronously, and a frame is shown once those it draws with are there.
- A shader carries `language: 'wgsl'` (packs, `shader` fills, `shader` effects); absent means WGSL.
- **Any other language loads and draws nothing.** A document naming a non-WGSL source still parses, builds and plays, and nothing throws. Such a fill paints nothing and such an effect is skipped (the node renders as if it had none), and the renderer reports a `missing` issue (`fill:shader:<language>`, `effect:shader:<language>`) through `RenderContext.takeRenderIssues()`, which the playback controller turns into a render error (`buildErrors`, `onRenderError`). There is no automatic translation.

### Consequences

- The e2e shader scenes are WGSL, baselined on the wgpu renderer.
- naga adds about 0.3 MB gzip to the renderer's WASM. Moving validation into a WASM loaded on first use is possible if that ever matters.

## WebGPU is the only renderer; CanvasKit, SkSL and three.js are removed

Status: accepted (2026-11-07). Supersedes [Stay on CanvasKit (Ganesh, WebGL) and SkSL](#stay-on-canvaskit-ganesh-webgl-and-sksl) and the CanvasKit half of [User shaders are WGSL; SkSL loads but does not draw](#user-shaders-are-wgsl-sksl-loads-but-does-not-draw); amends [Core describes 3D as data; it never imports a 3D library](../../core/docs/why.md#core-describes-3d-as-data-it-never-imports-a-3d-library).

### Context

The wgpu renderer (`packages/renderer`) became the primary backend with CanvasKit (`skia-render`, `canvaskit`) kept as the fallback where WebGPU is missing, and three.js drew 3D on that fallback. Two backends meant two drawings of every feature to keep in step, and they still drew the same scene in different pixels, so the e2e suite ran two lanes with two baselines and twin scenes for the shader language each lacked. The custom CanvasKit build was a BSD-3 binary committed to the repository that nothing here could rebuild, and SkSL lived on only for it. WebGPU now ships in every browser the engine targets, and SwiftShader's adapter gives CI and servers a GPU-less one.

### Decision

- `@motionscript/canvaskit` and `@motionscript/skia-render` are deleted, and with them the three.js 3D backend and every benchmark against CanvasKit or other frameworks. `@motionscript/renderer` draws 2D and 3D (`crates/render3d` kept three r185's conventions, `packages/renderer/docs/history/3d-threejs-parity.md`, until [3D has one path to the canvas](#3d-has-one-path-to-the-canvas-in-linear-light)).
- `@motionscript/browser` depends on the renderer and builds it in: no `renderer` option, no fallback. Where there is no WebGPU adapter every entry that draws rejects with `WebGpuUnavailableError`. The renderer imports nothing from `browser` (that would be a cycle); what it needs from the platform is handed to `createWgpuRenderer`. The export frame loop that lived in `skia-render` is `browser`'s (`src/frame-loop.ts`).
- SkSL is gone from core: `ShaderLanguage` is `"wgsl"`. (Format 2 once stamped `language: "sksl"` on a stored SkSL shader so it kept loading; 1.0 reads no 0.x format, and that path was removed before launch.)
- `server` renders in-process on the native renderer, on a software adapter with `softwareRender`; e2e is the wgpu lane alone.

### Consequences

- A browser without WebGPU cannot play or export a scene. A host checks `isWgpuSupported()` and says so.
- Building the engine needs Rust and `wasm-bindgen-cli`: `pnpm build:lib` builds the renderer's WASM before `browser`.
- On Linux, anything that reads a frame back (browser tests) runs headed under Xvfb, since a headless page reads a SwiftShader WebGPU canvas back empty.
- 3D that only three.js drew is skipped and reported as `missing` until the renderer implements it: light and env maps, and dispersion.
- The image decode-resolution ladder and the CanvasKit-specific tests went with `skia-render`; the renderer decodes at its own texture limit.
- Every package is Apache-2.0; the BSD-3 split is gone. The two npm packages stay published at their last version and are deprecated there.

## Textured brushes are one ribbon running WGSL, built-ins included

Status: accepted (2026-12-02).

### Context

A stroke can look drawn with an airbrush, pencil, chalk, bristles or watercolour, or with a brush its author writes. A frame is a function of time, so a brush cannot leave paint behind for the next frame, and an export split across lanes must agree with playback.

### Decision

- One GPU thing draws them all: a ribbon of quads along the stroke's spine running a brush program (`fn brush(in: BrushIn) -> vec4f`), the third user-shader scope. The built-in brushes are such programs, not special cases. They may also read the renderer's own `ms_rib`.
- Prints are evaluated in the fragment, not baked into a texture: nothing is kept between frames, and the same path drawn at any zoom is drawn again at that zoom. Each quad draws only the prints on its own stretch of spine and the quads blend. A ribbon folded inside a tight bend would draw its prints twice, and a pixel looking along the spine would miss the other leg.
- Randomness is made from the seed and the place on the whole contour, and the spine is sampled at the same places however much of it is drawn, so a trim reveals without moving anything.

### Consequences

- A stroke that folds on itself is drawn twice there by a translucent author's brush; a wash takes the stronger instead, at the cost of a layer.
- A fill that needs bindings of its own (an image, video or shader) is drawn under the brush as a mask, so a program's `paint` is white there.

## 3D depth is reversed Z, with an infinite derived far plane

Status: accepted (2026-11-12).

### Context

Thin parts a hair apart (a plate lifted 0.002, lettering 0.004 above a token, beams just inside a slab) striped through each other in the templates. The 3D pass used `Depth32Float` with standard Z: float depth is densest near 0, standard Z puts the near plane there, and a bounds-derived near of `reach/1000` left steps of about `distance² × 6e-8 / near`, roughly 1e-3 units at 20 units away. `polygonOffset`, the documented way to separate coplanar surfaces, was dropped by the encoder.

### Decision

- The camera projection is reversed (near at 1, far at 0, `GreaterEqual`, depth cleared to 0). A perspective camera whose `far` is derived from the scene bounds gets an infinite far plane, since a finite one costs another ~10x of precision at `reach·10`; an authored `far` still clips.
- `polygonOffset` reaches the pipeline as depth bias, negated for reversed Z.
- Shadow maps keep standard Z; they have their own bias rules (three's).
- Not taken: a logarithmic depth buffer (writes `frag_depth`, losing early depth rejection) or a tighter derived near (it only helps standard Z and clips close cameras).

### Consequences

- At 20 units, surfaces 0.001 apart resolve; truly coplanar overlaps still fight and are an authoring error (`core/docs/3d.md`).
- `Mat.depth()` reads the fragment's own z, which equals three's `1 - gl_FragCoord.z`.
- The decoder reads no older scene stream than its own.

## 3D shaders are functions the renderer calls, and a simulation is a replay

Status: accepted (2026-12-02).

### Context

A surface, a sky, a particle system or a fluid could not be written as a component: the 3D material shader took GLSL and never drew, and there was no compute. WebGPU can do all of it, with bind groups, pipelines, passes and buffers an author would manage. A simulation also needs what the engine rules out: a frame that depends on the one before it.

### Decision

- An author writes WGSL functions with fixed names (`surface`, `shade`, `vertex`, `sky`, `post`, `medium`, `texel`, `element`) or a kernel, and names what they read. The renderer writes every binding and refuses the author's own, which nothing would bind (a native pipeline using one ended the host process).
- What a shader reads of the frame (the scene behind, its depth, a mirror, the sky) is read off its source, and a scene pays for what it names. A scene with no user shader was left as it was (within a rounding of one level: six scenes of every built-in material differed from 1.1.0 in 4 pixels of 3.1 million).
- A simulation's state at a step is the replay of every step before it, with the parameters each had, from its seed. Checkpoints bound the replay. Not taken: keeping state between frames (a scrub or an export lane would show another picture) and baking every step ahead of time (a million particles over six seconds is 11 GB).
- A kernel over a resource stops at its end by itself, and a dispatch is bounded.

### Consequences

- Seeking into a simulation costs the steps since the nearest checkpoint, and each parallel export lane pays its own way to its first frame.
- Two GPUs may round a chaotic simulation apart; on one, a frame is the same however it is reached.
- HDR post moved fog and blending to linear light in the scenes that used it; since [3D has one path to the canvas](#3d-has-one-path-to-the-canvas-in-linear-light), every scene is there.

## Panoramas and models are read in TypeScript, and posed on the CPU

Status: accepted (2026-12-02).

### Context

HDR and EXR panoramas, glTF models, and the `ssao`, `dof` and `outline` passes were recorded and drew nothing.

### Decision

- The parser is our own. A glTF file is a small format; what is large is turning it into this renderer's stream, its materials and its poses, and a loader written for another scene graph brings that graph with it. What is hard to write, unpacking compressed meshes, is meshoptimizer's and Draco's own decoders, bundled in chunks a page loads only when a file needs them. Not taken: KTX2 textures. The decoders that read them everywhere are a transcoder of 450 KB and more behind a second engine's package; a file that requires them is refused by name.
- Clips are sampled in TypeScript at the time a scene gives, and the stream carries matrices and weights. Vertices move on the GPU, in a compute pass, so the draws and their shadows read ordinary vertices and a user's `fn vertex` still runs after them.
- A panorama is filtered once, on the GPU, into the map a sky shader already drew into. The photo studio is painted there too, rather than on the CPU: a panel moves every frame at the cost of a few small passes, and one shader paints it for every platform.
- What an environment lights matt surfaces with is nine colours reduced from that map on the GPU, since a sky shader's has no other copy. The sun is taken out in TypeScript instead, from the picture as it was read: a half float holds no more than 65504, and suns are brighter.
- An outline is found in object ids, not in depth or normals: it goes around what an author drew, wherever the surface bends.

### Consequences

- A model's clip costs CPU time in proportion to its nodes and channels, not its vertices.
- An outline around a component goes around each thing it draws, and around a model as a whole.
- Files are read by the host's `loadBytes`, so a `.gltf`'s neighbours must be where its own address says.

## Brushes that are shapes become filled outlines

Status: accepted (2026-12-02)

### Context

A stroke can vary in width (`profile`), be drawn with an oval tip (`nib`), wobble (`rough`) or be vector artwork laid along its path. The renderer's stroker draws one width, so each needed either a stroker of its own in Rust, stamps of the tip, or an outline made before the renderer.

### Decision

The adapter builds the outline in TypeScript and hands it over as a filled compound (`web/src/adapter/brush/`). Stamping was ruled out: overlapping ovals scallop the edge, double up translucent paint and cost a node each. Teaching the Rust stroker widths was ruled out because the outline already draws exactly through what fills use, coverage and boolean union, and the spine it is built on is the one the textured ribbons need in TypeScript anyway.

The outline is many same-wound pieces rather than one traced edge. A single edge offset by the width crosses itself wherever the path bends tighter than it is wide, and those loops wind backwards and cancel what lies under them. Pieces that all wind one way cannot cancel, and the compound's non-zero union makes them one silhouette, so overlaps neither thicken the anti-aliased edge nor darken a translucent stroke.

Noise and random copies are functions of (seed, contour, arc length or copy index) alone. Anything drawn in order from a generator would move when a trim changes how many are drawn.

### Consequences

- No Rust or WGSL: any paint, blend or shadow a fill takes works on these strokes.
- An animated trim rebuilds the outline each frame, and the renderer unions it again; the sampling is kept, so a 2,000-segment path costs about 2 ms more than a plain stroke.
- Text and boolean results have no contour in the adapter, so their strokes draw plain and say so.
- Artwork is bent as polygons: straight chords between the spine's points, finer as the device scale passes each power of two.

## 3D has one path to the canvas, in linear light

Status: accepted (2026-12-24). Amends [WebGPU is the only renderer; CanvasKit, SkSL and three.js are removed](#webgpu-is-the-only-renderer-canvaskit-sksl-and-threejs-are-removed).

### Context

A plain scene was tone mapped and encoded in each material's shader, blended and fogged in encoded colour, and resolved straight onto its canvas, as three.js does. A scene with an effect went another way, in HDR, where fog and blending were linear and `toneMapped: false` was ignored. So adding a bloom changed colours it had nothing to do with. Glass and reflections drew everything opaque a second time, occlusion multiplied the finished picture, sunlight included, and realism work (area shadows, bounced light) had two paths to land on.

### Decision

- One path: shadow maps, mirror, depth and normals, indirect light, the opaque scene in HDR, its capture, what reads it, air, effects, and one present pass that tone maps. A frame records only the passes it needs. The former direct path is gone, not kept behind a switch.
- Fog and blending are linear everywhere. Matching three.js is no longer a goal; its formulas stay where they are right.
- The mirror's picture and the opaque capture are layers of one texture, so they take one of a stage's 16 texture bindings.
- Present maps each of the four samples before averaging. Not taken: a hardware resolve before the curve. It is cheaper and leaves jagged edges around everything bright.
- Exact colours are marked in a second target rather than run through the curve's inverse: the inverse of white is a radiance of about 25, which bloom would light up.

### Consequences

- Half-transparent things over dark ones look lighter than they did, fog reads stronger on dark objects, and clear glass over an empty canvas is clear.
- Occlusion no longer dirties sunlit surfaces.
- The smallest scenes pay for storing and presenting HDR samples: about 0.1 ms at 1080p and 0.3 ms at 4K on an M4.

## Indirect light is gathered at half size, from a view of its own

Status: accepted (2026-12-24).

### Context

Light from all around fell on every surface alike, so corners and the ground under things looked flat. The `ssao` pass before took its light from a hemisphere of points and blurred it over depth edges: grey smears beside thin things, and no colour. A frame depends on its document and time only, so nothing can be collected over frames, which is what most such techniques lean on.

### Decision

- Occlusion and one bounce come from one search, over sectors of the hemisphere (after Therrien, Levesque and Gilet, "Screen space indirect lighting with visibility bitmask"). A horizon alone can't let light through behind a thin thing.
- It reads a view of its own: half size and at most 540 lines, one sample, a little wider than the picture, with the unseen ground in it. Finer than that it cost 9 ms at 4K, and thin things looked no better for it. The scene's own depth has four samples, no ground, and ends where the picture does.
- **The light to bounce is drawn with that view, not worked out where a step lands.** Drawing it costs 0.3 ms in a room at 1080p on an M4. One more lighting of a texel costs 0.25 ms, shadow map and all, and a texel has up to eight places that send it light, besides a layer for their colours.
- **It knows how thick things are.** One view says where a thing begins, not where it ends, and a guess is wrong for walls or for poles: niches came out half as dark as rays say. The far faces of closed meshes, drawn once more, take 0.02 ms in a room at 1080p on an M4. Guessing it from how wide a thing looks along the slice changed next to nothing.
- Direct light is never dimmed. A surface's own shadows have their maps.
- A stage has it unless it says no: someone who doesn't know the switch should get a picture that looks right. Where colours stay as written, or nothing is lit, it is off. In a full room at 1080p on an M4 the darkening takes 1.8 ms and the bounce 0.6 more, a quarter of the frame; a third of that is each surface reading the result. A few things on a ground take 0.3 ms.

### Consequences

- What the picture doesn't show can't darken or tint. A surface that is hidden, or seen only by its edge, can't either.
- Reflections of what stands near are as blurred as matt light. That is right for rough metal and a hint for polished; `ssr` and `mirror` are sharp.
- Things thinner than two pixels are seen now and then by the half-size view: they give no light back and take their neighbour's.

## Light inside a body is worked out at each pixel, from its shadow

Status: accepted (2026-12-24).

### Context

Skin, wax, marble and leaves looked like painted plaster: light stopped at the surface. The two usual ways are to blur the finished light over the picture, which wants more targets and passes and shows nothing of a light behind, and to widen the light's cosine, which is cheap but makes light out of nothing and lights thick things from behind.

### Decision

- A widened cosine that keeps its energy, and light through the body by how thick it is. The shares of the two are those of a ball, so together they send back no more than came in.
- How thick comes from the light's shadow map, which has it for every shape and pose. Where there is none, a ray into the mesh at each vertex, measured once.
- The blur over the picture stays out. It would sharpen close-up skin, where pores and the edge of a cast shadow should soften too.
- At the edge of the shade the shape is believed before the map. Depth there falls off within a texel by more than light gets through, so the map alone stains marble brown and skin red.
- Six places on the map a pixel, four texels each, the same places for all pixels. Fewer, or different ones shared between neighbours, show as steps or a grid.

### Consequences

- Only a material that has it pays: it is a pipeline switch, and the mesh's thickness is a buffer of its own. With it `real-organic` takes about 1.5 ms more at 1080p on an M4, over the 0.5 aimed at.
- The edge of a shadow cast on such a body is as sharp as on any other.
- A lamp inside a body lights what stands around as if the body weren't there.

## A sampled export averages finished pictures

Status: accepted (2026-12-24).

### Context

A preview works out how much of a wide light reaches a point and tone maps that. A sampled export casts a hard shadow from one part of the light per subframe, tone maps, and averages. In a half shadow on an overexposed surface the curve has flattened the lit samples, so the export is a little darker there than the preview. The same holds for a blurred highlight: averaged before the curve it would keep its strength over a wider disc.

### Decision

The average stays after the tone curve.

- Subframes average the whole canvas, with the 2D nodes, effects and masks over and under a viewport, each at the sample's own time. Averaging a viewport's light first means every sample has to be drawn in 3D before the first can be composited in 2D: a second walk through the shutter, and an HDR sum per viewport kept across it.
- It would give jagged edges back. An edge between a bright and a dark thing, averaged before the curve, comes out as bright as the bright one until nearly all samples are off it. That is why present maps each of the four samples of a pixel before averaging them, and an export's samples smooth the same edges.

### Consequences

- Half shadows on surfaces brighter than page white differ between preview and export by up to the curve's flattening; at the strengths a stage starts with it can't be seen.
- Bright points out of focus are dimmer discs in an export than in a preview. A bloom before the curve, or an emission that is stronger, makes up for it.
