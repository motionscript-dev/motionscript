---
"@motionscript/core": minor
"@motionscript/renderer": minor
---

3D material layers. A standard or physical material takes `layers`, an ordered stack (index 0 on top, at most 8) painted over the base material: each layer changes the colour, roughness or metalness by an amount, where a region (`all`, `edges`, `facing`, `bottom`) and a pattern (`even`, `noise`, a `picture` whose luminance is the mask) agree, times its `strength`. Strength, amounts and colours tween with `materialTo`. A material without layers renders as it did. Scene stream v8.
