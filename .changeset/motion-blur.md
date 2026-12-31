---
"@motionscript/core": minor
"@motionscript/sdk": minor
"@motionscript/renderer": minor
"@motionscript/runtime": minor
"@motionscript/browser": minor
"@motionscript/server": minor
"@motionscript/cli": minor
---

**Breaking:** Motion blur is one property, `motionBlur`, on a scene, a group, a 2D or 3D object and a `canvas3d`, in degrees of the frame's movement (180 as film does), or `{ amount, x, y, alignment }`. It shows in the preview too, drawn in one pass. A scene's `samples` above 1 draws it exactly, from that many draws a frame. The `motionBlur` effect, a `canvas3d`'s `shutter`, the export's `sampling.shutter` and `shutterAngle` and the CLI's `--shutter` are gone; documents of format 6 and before are converted (format 7).
