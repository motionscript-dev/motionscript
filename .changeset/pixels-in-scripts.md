---
"@motionscript/core": patch
"@motionscript/sdk": patch
"@motionscript/renderer": patch
"@motionscript/renderer-native": patch
---

A pattern a 3D script measures in pixels is as large in an exported video as in the preview. `in.pixel` and `viewport()` count the picture's own pixels, as a line's `weight` does, in materials, lightings, masks, shadows, tones, finishes and effects; an export is drawn at twice the size and averaged down, so dots and strokes came out half as large. So did the dots of a `Mat.points` sized in pixels (`sizeAttenuation: false`, or an orthographic camera).
