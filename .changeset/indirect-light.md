---
"@motionscript/core": minor
"@motionscript/sdk": minor
"@motionscript/renderer": minor
"@motionscript/renderer-native": minor
---

**Breaking:** a 3D stage has `indirect` light, on by default, so 3D pictures change: `indirect: false` draws them as before. It stays off with `tone: "none"` and where nothing in the scene is lit.

A 3D stage has `indirect` light: corners, creases and the foot of a thing darken, and what stands near lends its colour, as a red wall does to the floor beside it. What glows lights what is near it. `indirect: { strength, reach, bounce }` sets it and `indirectTo` moves it.

**Breaking:** the `ssao` post pass (`Post.ssao`) is gone. Sunlit surfaces no longer darken with it, and it draws no grey bands behind thin things.

Migration: `post: [{ type: "ssao", radius, intensity }]` becomes `indirect: { reach: radius, strength: intensity, bounce: 0 }`. Leave `bounce` out for the colour as well.
