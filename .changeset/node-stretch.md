---
"@motionscript/core": minor
"@motionscript/renderer": minor
---

Every 2D node takes `scaleX` and `scaleY`, a stretch along its own axes on top of `scale`, so a squash and stretch distorts what is drawn (fill, stroke, text) without a new layout. The outline, picking and `global` follow it; `global` and the box a host reads gain `scaleX`/`scaleY`, the on-screen size of one unit along each of the node's axes. `scaleTo` also takes `scaleX` and `scaleY`. On a stretched node a thin stroke is no longer snapped to whole pixels, and pictures are sampled for the longer axis.
