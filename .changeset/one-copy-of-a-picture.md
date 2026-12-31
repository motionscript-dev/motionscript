---
"@motionscript/renderer": patch
"@motionscript/renderer-native": patch
---

A picture used only in 3D is held once on the graphics card, not twice: a 4096 px one takes 85 MB in place of 171 MB. The original is brought back, before the frame is shown, when something in 2D draws it too.
