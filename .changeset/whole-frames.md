---
"@motionscript/core": major
"@motionscript/renderer": major
"@motionscript/renderer-native": patch
---

A frame is shown whole or not at all. While a shader compiles, a model or picture loads or a video's first frame decodes, the canvas keeps the frame before it, and the new one comes onto it by itself once everything it draws is there. Before, a 3D scene could show without some of its materials, and a WGSL fill, effect or brush was left out until it had compiled.

`onFramePainted` is called once the frame is on the canvas, so a placeholder can wait for the first one. A render context says so too: `shown`, and `onShown` when a frame that had to wait gets there. A frame whose drawing throws leaves the one before it standing.

The 3D pipelines of a scene, those of the author's own shaders among them, are compiled together beside the page, and shared by every surface on the device.

Removed: `whenShadersReady` of a host render context, which had nothing left to wait for.
