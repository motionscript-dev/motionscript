---
"@motionscript/core": minor
"@motionscript/renderer": minor
"@motionscript/renderer-native": minor
"@motionscript/runtime": minor
"@motionscript/browser": minor
"@motionscript/server": minor
"@motionscript/cli": minor
---

**Breaking:** a still that names no `samples` averages the shadow of a `softBox` over 16 draws, so it comes out smooth. The rest of the picture stays as it was, and a still without such a shadow is drawn once as before. A video needs no `samples` for it.

Migration: a stored document needs nothing. Pass `sampling: { samples: 1 }`, or `--samples 1`, where a still must be quick rather than smooth, as in a preview redrawn on each edit.
