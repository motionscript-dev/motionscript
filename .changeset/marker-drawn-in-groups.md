---
"@motionscript/renderer": patch
"@motionscript/renderer-native": patch
---

A long `nib` stroke no longer gets slower to draw on as it grows. The pieces its outline is made of are joined in groups that are kept, so only the end being drawn is worked out again.
