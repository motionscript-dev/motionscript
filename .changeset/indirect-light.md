---
"@motionscript/core": minor
"@motionscript/sdk": minor
"@motionscript/renderer": minor
"@motionscript/renderer-native": minor
---

**Breaking:** a 3D stage has `indirect` light, on by default, so 3D pictures change: corners, creases and the foot of a thing darken, and what stands near lends its colour, as a red wall does to the floor beside it. What glows lights what is near it. `indirect: { strength, reach, bounce }` sets it and `indirectTo` moves it. It stays off with `tone: null` and where nothing in the scene is lit. The `ssao` post pass (`Post.ssao`) is gone.

Migration: `indirect: false` draws a scene as before. `post: [{ type: "ssao", radius, intensity }]` is `indirect: { reach: radius, strength: intensity, bounce: 0 }`; leave `bounce` out for the colour as well.
