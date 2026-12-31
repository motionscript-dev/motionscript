---
"@motionscript/core": patch
"@motionscript/renderer": patch
"@motionscript/renderer-native": patch
"@motionscript/sdk": patch
---

A pattern a 3D script measures in pixels is as large in an exported video as in the preview. `in.pixel` and `viewport()` count the picture's own pixels, as a line's `weight` does, in materials, lightings, masks, shadows, tones, finishes and effects; an export is drawn at twice the size and averaged down, so dots and strokes came out half as large. So did the dots of a `Mat.points` sized in pixels (`sizeAttenuation: false`, or an orthographic camera). The hatching and risograph looks keep their pattern too. If you copied `hatching.wgsl`, take it again. In a grid that `Gpu.scene` draws into they count the picture's pixels as well, so dots and patterns stay round in a grid that is wider or taller than the picture.
