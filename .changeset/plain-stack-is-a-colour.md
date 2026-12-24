---
"@motionscript/core": patch
---

A 3D `fill` that is a stack of one plain colour, `[{ type: "solid", color }]`, is that colour instead of a painted picture of it. It costs no texture, tweens as a colour and tints `maps.color`, which it used to hide.
