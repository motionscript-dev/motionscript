---
"@motionscript/core": patch
"@motionscript/sdk": patch
"@motionscript/renderer": patch
"@motionscript/renderer-native": patch
"@motionscript/runtime": patch
"@motionscript/browser": patch
"@motionscript/server": patch
---

Edges and averages of 3D are mixed as light, like the rest of the scene, so a thin light line on a dark ground no longer fades and a thin dark one on a light ground no longer thickens.

- Edges over a plain `fill`: in a scene of hair-thin bars the error against an exact picture went from 15.5% to 8.6%. Every such edge looks slightly different, and a crowd of things smaller than a pixel can come out a little lighter or darker; surfaces look as they did.
- A video's frames are drawn at twice the size and averaged down, now as light too, so an exported frame is closer to the preview: the error of an ordinary lit scene went from 2.0 to 0.8 levels (root mean square). It works where the canvas's own pixels are the frame's: not turned, scaled or between pixels, and up to its `maxPixelRatio`. 2D shapes and text are averaged as before.
- A still or a video with `samples` keeps the brightness of its outermost row of pixels, which came out darker than the picture beside it.
