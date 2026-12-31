---
"@motionscript/renderer": patch
"@motionscript/renderer-native": patch
---

A mesh with `subsurface` that is another one in every frame, such as a growing tree, is measured many times faster. A leaf made of a few triangles counts as the sheet it is, and no longer takes the way to the next leaf for its thickness.
