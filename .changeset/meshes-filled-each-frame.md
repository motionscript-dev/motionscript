---
"@motionscript/renderer": patch
"@motionscript/renderer-native": patch
---

A mesh whose `position` and `normal` are filled again every frame (`Geo.buffer` with a `revision`, or a parametric surface) is sent and stored without the rest of it, where its triangles, UVs and colours are the same as before.
