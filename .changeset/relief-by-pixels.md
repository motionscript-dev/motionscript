---
"@motionscript/core": minor
"@motionscript/renderer": minor
"@motionscript/renderer-native": minor
---

`relief: { height: 0.02, by: "pixels" }` draws a height picture or noise without moving the mesh: each pixel finds where its line of sight meets the relief, which hides and shades itself. A brick wall is two triangles instead of a million. The outline of the mesh stays straight.

A mesh that is moved, by `relief.height` alone, doesn't come apart at its edges any more. It is cut finer so it can take the shape of its heights, and faces that meet at a hard edge stay joined: a noise or a projected picture pushes the edge out with them, and a picture laid by uv leaves the edge where it is.
