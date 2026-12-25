---
"@motionscript/renderer": patch
"@motionscript/renderer-native": patch
---

The first 3D frame no longer compiles shaders it doesn't use: indirect light's of the other kind (with a bounce or without), and the one that mixes two environments.
