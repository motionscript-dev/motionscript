---
"@motionscript/core": minor
---

Video schedules read each segment from its own `from`, so a later segment can jump anywhere in the file. A segment also takes `to` (its out-point), `loop` (repeat `from` to `to`) and ramped `speed` and `volume`; the Video's `play` command takes the same `to`, `loop` and ramps for its sound. A segment with neither `to` nor `loop` keeps the node's trim and loop, so existing schedules play as before.
