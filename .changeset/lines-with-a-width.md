---
"@motionscript/core": minor
"@motionscript/sdk": minor
"@motionscript/renderer": minor
"@motionscript/renderer-native": minor
"@motionscript/math": patch
---

**Breaking:** a `weight` above 1 used to be ignored and now shows. `Line3D`, `Paint3D.lines`, the axes and grids of the math kit and the globe's lines draw round bars with joined corners and round caps where they drew square bars, and a `Line3D` with a `geometry` or a `material` is as thick as its `stroke` says instead of one pixel. A `Line3D`'s weights, and those of every 3D component's `stroke`, are still millimetres where the stroke has no `weightUnit`.

3D lines have a real width. `Graphics3D.line` takes a 2D stroke's words: `weight`, `cap`, `startCap`, `endCap`, `join`, `miterLimit`, `dash`, `dashOffset`, and any `fill`. `weightUnit` says what the weight is counted in:

- `"px"` (the default): as thick at any distance, and clean on a surface it lies on.
- `"m"`: a round bar in the scene, which is lit, casts shadows and is picked like any mesh. It is never drawn thinner than a pixel, so a fine one doesn't break up into dots.

Migration: set `weight: 1` on a `Graphics3D.line` that should stay thin; on a `Line3D`, lower its stroke's `weight`.
