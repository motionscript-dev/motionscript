---
"@motionscript/core": minor
"@motionscript/renderer": minor
"@motionscript/renderer-native": patch
"@motionscript/react": minor
---

**Breaking:** a frame is shown whole or not at all. While a shader compiles, a model or picture loads or a video's first frame decodes, the canvas keeps the frame before it, and the new one comes onto it by itself once everything it draws is there. Before, a 3D scene could show without some of its materials, and a WGSL fill, effect or brush was left out until it had compiled. `whenShadersReady` of a host render context is gone, as it had nothing left to wait for.

Migration: a stored document needs nothing. A host that awaited `whenShadersReady` deletes the call; to know when a frame is on the canvas, use `onFramePainted`, or `shown` and `onShown` of the render context.

- A canvas that is resized while the next frame waits keeps the picture it has instead of going blank. `RenderSurface.mount(target, { width, height, taken })` says the size to draw at; the canvas takes it, and `taken` is called, on the task that draws the first whole frame there. `MotionStage` does this by itself, before a parent's layout effect can repaint.
- `controller.waitsFor()` says what holds up the frame to come, files or shaders, and how many of them are there, for a host that shows progress.
- A frame whose drawing throws leaves the one before it standing.
