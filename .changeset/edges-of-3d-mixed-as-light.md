---
"@motionscript/core": patch
"@motionscript/sdk": patch
"@motionscript/renderer": patch
"@motionscript/renderer-native": patch
---

Edges of 3D over a plain `fill` are mixed as light, like the rest of the scene, so a thin light line on a dark ground no longer fades and a thin dark one on a light ground no longer thickens. In a scene of hair-thin bars the error against an exact picture went from 15.5% to 8.6%. Every 3D edge over a plain `fill` looks slightly different; surfaces look as they did, but a crowd of things smaller than a pixel can come out a little lighter or darker.
