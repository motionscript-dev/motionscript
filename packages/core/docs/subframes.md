# Subframes: motion blur and antialiasing on export

An export can draw each frame several times and average the draws in linear
light. Each draw, a **subframe**, differs from the frame in four small, fixed
ways:

| Offset | What it gives | Where |
|---|---|---|
| A time inside the open shutter | Motion blur | `StateEvaluator.stateAtSample` re-evaluates the clip there |
| A fraction of a pixel | Antialiasing (and why `supersample` drops to 1 from 4 samples) | the 2D root transform; the 3D projection |
| A point on the lens | Depth of field in 3D, instead of the preview's blur | the 3D view matrix (thin-lens shear) |
| A point on a light's area | Soft shadows in 3D | each shadow-casting light's position |

The code is `runtime/subframes.ts` (the sequence and which nodes shutter on
their own), `runtime/frame-loop.ts`'s `drawFrame` in `@motionscript/runtime`
(the loop), and the renderer's `accum` (the average).

## The sequence

`subframeSamples(count)` is the only source of offsets: Halton, bases 2 and 3
for the pixel, 5 and 7 for the lens (through Shirley–Chiu's concentric map to
the disk), index from 1. The light steps by the plastic number, which lies evenly
for any count, where Halton's next bases run along diagonals at 16. Time is stratified instead,
`(i + 0.5) / count`, **ascending**, so the samples walk forward through the
frame: a video decoder and a simulation's replay only ever step forward. One
sample is the frame itself, unshifted. Nothing is random, so the same frame
comes out with the same pixels every time.

## Who shutters

- `sampling.shutter` is the camera: every node is evaluated at each sample's
  time across `shutterAngle` degrees centred on the frame.
- A **`motionBlur` effect** is the node's own shutter: `length`% × 3.6 ×
  `strength` degrees, `alignment` the phase (`'behind'` trails the frame). Its
  subtree is evaluated at its own times even when the export has no shutter.
  With `axis` anything but both axes it keeps the velocity smear, since a
  shutter cannot blur one axis.
- A **3D viewport's `shutter`** prop (degrees) does the same for the viewport.

A node whose shutter differs from the scene's is a **shutter class**
(`shutterClasses`; the outermost one wins). For each sample, each class is
evaluated at its own time, laid out and drawn into a scratch doc
(`captureNodes`), and its drawing replaces the node's in the scene's own pass,
carried by the parent as it stands in that pass. Nothing else is evaluated more
than once per sample.

Only drawing is sampled: the motion blur of a node *is* its subframes, so a
time-sampled `motionBlur` draws no smear in an export, only a short
directional blur of `radius / samples` per subframe to close the gaps between
copies. A preview, and an export of one sample, still draws the velocity smear.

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
