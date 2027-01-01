---
"@motionscript/core": minor
"@motionscript/sdk": minor
"@motionscript/renderer": minor
"@motionscript/runtime": minor
"@motionscript/browser": minor
"@motionscript/server": minor
"@motionscript/cli": minor
---

**Breaking:** motion blur is one property, `motionBlur`, on a scene, a group, a 2D or 3D object and a `canvas3d`, in degrees of the frame's movement (180 as film does), or `{ amount, x, y, alignment }`. It shows in the preview too, drawn in one pass. A scene's `samples` above 1 draws it exactly, from that many draws a frame. The `motionBlur` effect, a `canvas3d`'s `shutter`, an export's `sampling.shutter` and `shutterAngle` and the command line's `--shutter` are gone.

Migration: a stored document needs nothing, as format 7 turns the effect and the `shutter` into the property. In code, `effects: [{ type: "motionBlur", length: 50 }]` is `motionBlur: 180`, a hundred percent of `length` being 360 degrees, and `shutter: 180` is `motionBlur: 180`. In place of `--shutter 180`, or `sampling: { shutter: true, shutterAngle: 180 }`, set the scene's `motionBlur`, and its `samples` or `--samples 16` for the exact one.
