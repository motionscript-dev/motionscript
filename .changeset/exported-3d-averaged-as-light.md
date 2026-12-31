---
"@motionscript/core": patch
"@motionscript/runtime": patch
"@motionscript/renderer": patch
"@motionscript/renderer-native": patch
"@motionscript/server": patch
"@motionscript/browser": patch
---

Exported 3D keeps its light. A video's frames are drawn at twice the size and averaged down, and that average was of stored colour values, which thinned bright 3D lines on a dark ground and thickened dark ones on a light ground. 3D is averaged as light now, so an exported frame is closer to the preview and to an exact picture: the error of an ordinary lit scene went from 2.0 to 0.8 levels (root mean square), and that of thin light lines on black from 5.8 to 2.1. 2D shapes and text are averaged as before, as they already match the preview.

It works where the canvas's own pixels are the frame's: not turned, scaled or between pixels, and up to its `maxPixelRatio`. Edges over what lies behind the canvas follow its own plain `fill`, as in the preview; without one they stay as they were.
