---
"@motionscript/core": minor
"@motionscript/sdk": minor
"@motionscript/renderer": minor
"@motionscript/renderer-native": minor
---

Noise is the same on every graphics card, so a preview and an export made on another machine agree: `hash`, `noise`, `fbm`, `voronoi` and `curl` in your own shaders, film grain, the scatter, block-displace and progressive-blur effects, the fractal noise fill and the dither that hides banding. Grain shows no stripes on any card. Each looks and works as before, but its pattern is a different draw, so a pixel comparison with an older render differs. In a shader a call costs about 40% more.

`noise`, `fbm`, `noise3` and `fbm3` can be called in code, and give the same answers as in a shader: code can stand things on ground that a shader raises.
