---
"@motionscript/renderer": patch
"@motionscript/renderer-native": patch
---

Grain no longer shows stripes on some graphics cards. Its noise came from a `sin()` hash, which is only as random as the card's `sin()` is precise; it now comes from an integer hash that every card computes the same. The strength, grain size, `seed`, `animated` and `colored` work as before, but the speckle itself is a different draw, so a pixel comparison against an older render will differ.
