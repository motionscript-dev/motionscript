---
"@motionscript/core": minor
"@motionscript/renderer": minor
"@motionscript/renderer-native": minor
---

`relief: { height: 0.02, by: "pixels" }` draws a height picture or noise without moving the mesh: each pixel finds where its line of sight meets the relief, which hides and shades itself. A brick wall is two triangles instead of a million. The outline of the mesh stays straight.
