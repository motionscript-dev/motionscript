---
"@motionscript/core": patch
---

A document's `moveTo`, `rotateTo` and `scaleTo` rows now honour `pivot`. Their command declarations did not list it, so it was dropped before reaching the node, and the transform origin a step points at was written once when the command was built, then lost each time the timeline restored the node to evaluate a frame. The step now restates it on every seek.
