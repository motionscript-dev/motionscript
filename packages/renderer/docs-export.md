# Export through the wgpu renderer

Phase 5 (DESIGN.md §8). `@motionscript/browser`'s `exportVideo` (and
`exportVideoParallel`, which renders frame-range chunks across lanes and joins
them without re-encoding) drives core's frame loop around a surface of this
renderer: per frame `loadAt` → `stateAt` → `layout` → `renderSettled`, then
the frame goes to the encoder.

## How a frame reaches the encoder

- **No readback.** The encoder is mediabunny's `CanvasSource` on the WebGPU
  canvas itself. Wrapping the canvas in a `VideoFrame` takes ~0.0–0.1 ms, the
  same as a copy through a 2D canvas, so frames are encoded from the WebGPU
  canvas directly.
- **Encoder settings** are the exporter's defaults: avc,
  `motionGraphicsBitrate` (0.8 bits per pixel per frame, at most 200 Mbps;
  encoders leave what a calm picture does not need), a key frame every
  1 s, `latencyMode: quality`, `contentHint: detail`,
  `hardwareAcceleration: no-preference`.
- **A see-through export** (`transparent`) sets the render context's
  `frameBackground` to `"transparent"`, so nothing is behind the picture. An
  encoder takes no alpha: a WebM carries it as a second VP9 picture, which
  mediabunny (browser) and libvpx (server) make from planar 4:2:0 with alpha.
  Colours go in straight, and a pixel nothing is on takes the colour beside it,
  so no black bleeds into an edge. In a browser that is a readback a frame
  (`browser/src/see-through.ts`), which also reads such a video: mediabunny's
  own merge of the two pictures garbles sizes the decoder pads. On a server the
  GPU converts (`renderer-native/native/src/export/convert.rs`), and videos with
  alpha are read by libvpx, as ffmpeg's own VP8 and VP9 decoders leave it out.
- **Supersampling.** The default `supersample: 2` renders 4× the pixels and
  lets the encoder's `transform` scale the canvas down to the output size
  (`convert.rs` on a server). Both average stored values, which 2D matches the
  preview by. A 3D picture is averaged as light before it is laid in
  (`average3d.rs`, for both): every block of pixels that becomes one gets its
  own average, and averaging those again changes nothing. The loop says how many
  pixels that is across (`oversample` on the render context). It is done only
  where the picture's pixels are the frame's, so not for a viewport that is
  turned, scaled or between pixels, or drawn smaller than the frame because of
  its `maxPixelRatio`. An edge that ends on nothing is mixed with the viewport's
  own plain `fill` (`under`), as present does; what lies behind the viewport
  isn't looked at, as every edge would change when something passes there. It
  takes a texture of the output's size (8 MB at 1080p, 33 MB at 4K) and no time
  that shows in an export's.
- **One place a pixel.** A viewport with `antialias: false` is never averaged.
  Its scene is drawn at the size of what is written (`adapter/paint.ts`), its
  paint carries how many pixels across become one (`block`), and `prim.wgsl`
  gives each such block the one texel at its middle, whatever layer it is drawn
  in and however the viewport is turned or placed. A subframe's sub-pixel shift
  is left out of it. So an export's picture is the preview's of that size.
- **Subframes.** With `sampling.samples` above 1 each sample is drawn into an
  offscreen target and added, linear and premultiplied, into an f32 buffer
  (`accum.rs`, `accum_add.wgsl`); `accum_end` resolves the average onto the
  surface, which then encodes and reads back as any frame would until the next
  draw. The buffer is `width × height × 16` bytes and must fit the device's
  largest storage binding, or the frame draws once and reports
  `export:samples`.
- **The outermost pixels.** A sample shifts the whole picture, and what ends at the frame's edge with it, so half of the samples leave
  a part of each edge pixel bare. Those pixels leave such samples out: `accum_add` takes the shift, and the sum counts
  what each row, column and corner got.
- **A soft box in a still.** Drawn once, the shadow of a `softBox` is smooth but only about right near what casts it. A still that names no
  `samples` is therefore drawn once as ever and then 16 times more (`SOFT_BOX_SAMPLES`), with only the box's light point
  moving (`RenderSample.softBoxes`), and those are averaged. No pixel, lens or time moves, so text, edges and other
  lights' shadows stay as one draw has them. Nothing is drawn again where no soft box casts. It takes 0.3 to 0.7 s at 1080p.
  A video stays at one draw a frame: the same would take 10 s of it from about 5 s to minutes, and ordinary
  samples, though cheaper, soften text, as `supersample` drops to 1.
- **What subframes cost.** Each sample re-evaluates, lays out and draws the
  frame; decode and asset loads stay once per frame. Exporting 10 frames of the
  e2e `subframe-*` scenes at 960×540 through `@motionscript/server` on WARP (the
  software adapter, Windows, 2026-12-15; `e2e/scripts/bench-sampling.ts`), in ms
  per frame:

  | Sampling | `subframe-motion` (2D, text) | `subframe-3d` (shadows) |
  |---|---|---|
  | 1 sample, `supersample: 2` (the default) | 311 | 2,246 |
  | 1 sample, `supersample: 1` | 129 | 740 |
  | 4 samples, blurred across 180° | 954 | 2,773 |
  | 16 samples, blurred across 180° | 3,756 | 11,984 |
  | 16 samples, the 3D viewport alone blurred | 3,261 | 11,821 |

  A 3D sample costs one unsupersampled draw (11,984 ≈ 16 × 740); a 2D one about
  twice that here, the rest being the per-sample evaluation and text layout.
  Since 4 samples drop `supersample` to 1, they cost about what the default
  does. The default stays one sample, which smears motion in one pass: at 1080p on an RTX
  (2026-12-30) 1–3 ms a frame for up to 50 things moving in 2D and 3–5 ms for a 3D viewport, where 16 samples take 24–54 and about 60.
- **Video frames** are read off one forward WebCodecs stream per video
  (mediabunny `VideoSampleSink.samples` in browser's `src/videos.ts`, read by `engine/video.ts`), so each costs one
  decode, then `createImageBitmap` and a re-upload. Asking for each frame on
  its own (`getSample`) decoded again from the previous key frame every time.

## Where the time goes

Measured on Apple M4, Chrome headless on the GPU, 960×540 e2e scenes at 30
fps, scaled 2× for 1080p and 4× for 4K:

1. **The H.264 encoder sets the floor.** At 4K, VideoToolbox takes ≈ 14.5–15
   ms per frame (~65 fps) whatever is drawn; at 1080p the floor is ≈ 4 ms per
   frame, at 960×540 ≈ 2–3 ms. Only at the smallest size does render speed
   show in the total.
2. **Main-thread cost is small.** core (state, layout, recording into the
   doc): 0.2–3 ms per frame; sync + render submit: 0.2–2.4 ms.
3. **Dense strokes at 4K are GPU-bound** (math-vector-field: many arrows and
   strokes; path band cost, DESIGN.md §4.2).
4. **Long, many-path scenes** (math-surface-plot) spend 2.4–3.3 ms per frame
   in `render` (sync + submit), plus ~2 ms of GPU/encoder wait. The adapter
   context records a **new Doc every frame**, so every node is dirty and every
   frame re-sends and re-encodes the whole scene through the delta protocol:
   the retained renderer's main advantage (only changed nodes cross into
   WASM) is unused in this path.

## What would speed it up (in order of payoff)

1. **More encoders.** Above 960×540 the encoder is the bottleneck, and the
   render is cheap enough to feed more than one. `exportVideoParallel` splits
   the timeline on key frame boundaries; its lanes share the GPU process's
   encoder, so how many pay off is measured, not assumed. Beyond that, HEVC/AV1
   hardware encoders and a lower bitrate are the only levers.
2. **Retained docs across frames.** Have the context reuse node identities
   frame to frame (diff against the last doc) so `sync` sends only what
   changed. This targets the 2–3 ms per frame on long, dense scenes and the
   per-frame re-encode of 3D scenes.
3. **The 4K GPU hotspot** (math-vector-field): x-tiles for path bands
   (DESIGN.md §4.2).
4. **Worker + OffscreenCanvas:** render and encode in a worker so core's
   0.2–3 ms per frame overlaps GPU and encode work. The gain is modest while
   the encoder is the bottleneck. Its main value is keeping the UI responsive
   during a long export.
5. **Video frames:** upload the decoded `VideoFrame` directly rather than
   through `createImageBitmap`, keeping colour conversion consistent with
   `colorCorrect` (DESIGN.md §5.6).
