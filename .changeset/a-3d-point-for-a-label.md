---
"@motionscript/core": minor
"@motionscript/sdk": minor
---

A 2D component can ask where a point of a 3D scene lands in the picture, for a label or a callout: `toHere([x, y, z])` on a `Types.nodeRef()` to a 3D node, or to the canvas itself. The answer is `[x, y, 0]` from the component's centre, y up, on the frame being drawn, and `null` for a point behind the camera. It answered `null` before.
