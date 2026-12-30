---
"@motionscript/core": minor
"@motionscript/react": minor
"@motionscript/renderer": minor
---

A canvas that is resized while the next frame waits for a shader keeps the picture it has instead of going blank. `RenderSurface.mount(target, { width, height, taken })` says the size to draw at; the canvas takes it, and `taken` is called, on the task that draws the first whole frame there. `MotionStage` does this by itself.

`player.prepareSceneView()` compiles what `setSceneView` draws and a frame doesn't, so that the first look round a 3D scene is there at once.
