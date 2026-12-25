---
"@motionscript/core": minor
"@motionscript/sdk": minor
"@motionscript/renderer": minor
"@motionscript/renderer-native": minor
---

A 3D stage has `indirect` light: corners, creases and the foot of a thing darken, and what stands near lends its colour, as a red wall does to the floor beside it. `indirect: true`, or `{ strength, reach, bounce }`, with `indirectTo` to move them. Off by default.

**Breaking:** the `ssao` post pass (`Post.ssao`) is gone. Sunlit surfaces no longer darken with it, and it draws no grey bands behind thin things.

Migration: `post: [{ type: "ssao", radius, intensity }]` becomes `indirect: { reach: radius, strength: intensity, bounce: 0 }`. Leave `bounce` out for the colour as well.
