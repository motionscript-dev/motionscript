---
"@motionscript/core": patch
"@motionscript/renderer": patch
---

A shape inside a `Graphics2D` takes its own `opacity` (0 to 1), multiplied into every fill and stroke painted on it: `.rect({ …, opacity: 0.5 }).fill(…)`. It was ignored. Shapes of different opacities in one surface are painted one opacity at a time; `Graphics2D.opacity()` still dims the whole drawing as one layer.
