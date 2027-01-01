---
"@motionscript/renderer": minor
"@motionscript/renderer-native": minor
---

`bump_normal(in, height)` gives a surface script the normal of bumps from a height in the scene's units: `s.normal = bump_normal(in, noise3(in.local * 9.0) * 0.03)`. They are as steep in an export as in a preview.
