---
"@motionscript/core": patch
"@motionscript/react": patch
"@motionscript/renderer": patch
"@motionscript/renderer-native": patch
---

`nodeAt` tells which node is at a point of the frame by where a 3D node is drawn, not by the box around it, and `outlineNodes` draws a line around the true shape of 3D nodes over the picture, never in a screenshot or an export.
