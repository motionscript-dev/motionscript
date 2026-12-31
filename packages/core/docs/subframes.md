# Motion blur and subframes

`motionBlur` on the scene, a group, a 2D or 3D object or a 3D viewport says how
much of what it moves on the screen within a frame it smears across, in degrees
(360 all of it). A node without one has its parent's (`inheritMotionBlur`,
`attributes/motion/motion-blur.ts`). It is drawn one of two ways, and the scene's
`samples` says which: the same in a preview, a still and an export.

| | One sample (the default): Fast | More: Exact |
|---|---|---|
| How | the finished drawing is smeared along how far it moved since the frame before | the frame is drawn that many times through the frame and averaged |
| Knows | an object's own transform, its parents' and the camera's | everything: letters, shapes that change, shadows, reflections, arcs |
| Costs | one more evaluation of the frame, and a pass over each thing that moves apart (2D) or over the picture (3D) | a whole draw a sample |

## Fast

`StateEvaluator.traceAt` evaluates the frame before and keeps where each node
stood (`render/motion-trace.ts`) and each viewport's `Scene3D`. The renderer
does the smearing: `web/src/adapter/motion.ts` for 2D, `motion.rs` for 3D
([docs-3d-renderer.md](../../renderer/docs-3d-renderer.md#motion-blur)). 2D nodes
that move as one are smeared as one, so a scene that pans costs one pass.

What it can't know, and leaves sharp or straight: letters moving inside a text, a
shape that changes, what a shadow does, a reflection (but one [by rays](../../renderer/docs-3d-renderer.md#reflections-by-rays) shows what passes in it smeared), and in 3D the copies of an
instanced mesh, bones and the parts of a model, which move with their node only.
A smear is straight, so something that turns more than about 45° in one looks better Exact.

## Subframes

Each draw, a **subframe**, differs from the frame in four small, fixed ways:

| Offset | What it gives | Where |
|---|---|---|
| A time within the blur | Motion blur | `StateEvaluator.stateAtSample` re-evaluates the clip there |
| A fraction of a pixel | Antialiasing (and why `supersample` drops to 1 from 4 samples) | the 2D root transform; the 3D projection |
| A point on the lens | Depth of field in 3D, instead of the one-sample blur | the 3D view matrix (thin-lens shear) |
| A point on a light's area | Soft shadows in 3D | each shadow-casting light's position |

The code is `runtime/subframes.ts` (the sequence and which nodes are drawn at
times of their own), `runtime/sampled-frame.ts` (a frame's evaluations),
`runtime/frame-loop.ts`'s `drawFrame` in `@motionscript/runtime` (the loop), and
the renderer's `accum` (the average). A host may ask for more samples than the
scene does (`sampling.samples`, the CLI's `--samples`), never for a blur.

## The sequence

`subframeSamples(count)` is the only source of offsets: Halton, bases 2 and 3
for the pixel, 5 and 7 for the lens (through Shirley–Chiu's concentric map to
the disk), index from 1. The light steps by the plastic number, which lies evenly
for any count, where Halton's next bases run along diagonals at 16. Time is stratified instead,
`(i + 0.5) / count`, **ascending**, so the samples walk forward through the
frame: a video decoder and a simulation's replay only ever step forward. One
sample is the frame itself, unshifted. Nothing is random, so the same frame
comes out with the same pixels every time.

## Nodes at times of their own

A node whose blur differs from what it is in is a **shutter class**
(`shutterClasses`). For each sample, each class is evaluated at its own time,
laid out and drawn into a scratch doc (`captureNodes`), and its drawing replaces
the node's in the pass around it, carried by the parent as it stands there; a
class may lie in another. Nothing else is evaluated more than once per sample.

Three things are smeared the Fast way at any number of samples:

- a blur that takes more of one direction than of the other (`x`, `y`): no moving
  through time does that;
- a 3D viewport with an object in it that has a `motionBlur` of its own: one
  picture has one time;
- between two samples of anything that moves, the gap between them, so few samples
  don't show as copies.

## What it costs, what it cannot corrupt

- **N samples cost N evaluations, layouts and draws** of the frame (plus one
  more of each per shutter class); asset loads and decodes happen once per frame. A
  sampled export defaults `supersample` to 1 from 4 samples, which recovers
  most of the cost of the first four. Measured numbers: `renderer/docs-export.md`.
- **Every scene evaluates at fractional times.** There are no generator scenes:
  a clip is replayed from its commands at any time (`ClipInstance.evaluateAt`),
  presence is kept at the frame's own time (a node does not pop in a subframe
  early), simulations replay fixed steps and hold the last one inside a frame,
  and motion history (`velocity`, `previous`) is primed afresh at every
  evaluation. The frame's own state is evaluated first, and the next `stateAt`
  evaluates afresh rather than trusting a sample's state.
- **Audio is untouched:** it is mixed offline from the timeline, never from a
  draw.
- **A renderer that cannot average** (a context without `beginSamples`) draws
  the frame once, as before, and reports one `missing` issue,
  `export:samples`. The accumulation buffer also has to fit the device's
  largest storage buffer (`width × height × 16` bytes); a frame that does not
  fit draws once with the same issue.

## 3D

`Sample3D` (`render3d/src/sample.rs`) carries the pixel, lens and light points
into the 3D renderer for one draw. While it is active the lens
blur of a preview is skipped (the lens points blur instead, with the camera's own `focus` and `fStop`), the
shadows are as sharp as their map (the light points move the light across its own
`size`, so nothing is blurred twice), and the
viewport's quad is counter-shifted so its texels stay on the pixel grid while
the projection jitters. A `softBox` is seen from points all over its rectangle, and each sample blurs its shadow by its own share of that (`part`, one over the root of the number of samples); its highlight is exact in one draw. A sample with `softBoxes` moves that point alone, and all else draws as without samples: a still that names no `samples` averages `SOFT_BOX_SAMPLES` of those. Samples are averaged after tone
mapping ([why](../../renderer/docs/why.md#a-sampled-export-averages-finished-pictures)).
