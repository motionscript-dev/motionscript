---
"@motionscript/core": minor
"@motionscript/runtime": minor
"@motionscript/renderer": minor
"@motionscript/renderer-native": minor
"@motionscript/browser": minor
"@motionscript/server": minor
"@motionscript/cli": minor
---

**Breaking:** a still that names no `sampling.samples` averages the shadow of a `softBox` over 16 draws, so it comes out smooth. Text, edges and everything else in the picture stay as they were, and a still without such a shadow is drawn once as before. `RenderPass2D` backends get `RenderSample.softBoxes` and `drewSoftBoxShadows()`.

Migration: pass `sampling: { samples: 1 }`, or `--samples 1`, where a still must be quick rather than smooth, as in a preview redrawn on each edit.

One draw of a soft box's shadow, as in a preview and a video, is smooth where it had rows, steps and grain, so a video needs no `samples` for it. Frames with 16 samples and a soft box in a room draw three times as fast.

A sun's or a lamp's soft shadow has no bright dots any more where the shadows of a far and a near thing meet, and a soft box casts one at `shadows: 'low'` too.
