---
"@motionscript/core": patch
"@motionscript/renderer": patch
"@motionscript/renderer-native": patch
---

A model file's second set of texture coordinates is read. A picture that names it, usually the occlusion baked over a whole object beside a colour that repeats, was laid by the first set and darkened the wrong places. Pictures of one material that a file moves differently (`KHR_texture_transform`) each lie where it says too. A material may have two such places; the frame reports a third.
