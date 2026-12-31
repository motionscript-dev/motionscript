---
"@motionscript/core": patch
"@motionscript/renderer": patch
---

Scenes of thousands of 3D nodes take much less of a frame: a node that stands still, or a form whose props stay the same, is no longer worked out again each frame.
