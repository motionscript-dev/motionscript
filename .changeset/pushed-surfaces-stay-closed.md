---
"@motionscript/renderer": patch
"@motionscript/renderer-native": patch
---

A surface moved by `relief.height` no longer comes apart at its edges. The mesh is cut finer so it can take the shape of its heights, and faces that meet at a hard edge stay joined: a noise or a projected picture pushes the edge out with them, and a picture laid by uv leaves the edge where it is.
