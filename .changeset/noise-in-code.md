---
"@motionscript/core": minor
"@motionscript/sdk": minor
"@motionscript/renderer": minor
"@motionscript/renderer-native": minor
---

`noise`, `fbm`, `noise3` and `fbm3` can be called in code, and give the same answers as in a shader: code can stand things on ground that a shader raises.

Noise in your own shaders (`hash`, `noise`, `fbm`, `voronoi`, `curl`) is now the same on every graphics card. NVIDIA's cards rounded it differently, so a preview and an export made on another machine could differ, by a little at most points and by a lot at a few. On those cards a pattern may change slightly; AMD's cards and software drawing look as before. A call costs about 40% more.
