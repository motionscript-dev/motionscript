---
"@motionscript/core": minor
"@motionscript/sdk": minor
"@motionscript/renderer": patch
---

`sketch3d` stands a freehand drawing in a 3D scene. It takes the pens, strokes, `start`, `end`, `pace` and `progressTo` of a `sketch` on a sheet `width` by `height` metres, with a pen's `weight` in centimetres. Ink is flat colour whatever the light, shows from both sides, and is hidden behind solid things. Brushes are drawn as plain ink, a gradient gives its first colour, and erasers cut nothing.

`projectNode3D` also returns `sceneBounds`, what the node draws as a box in the scene's own frame.
