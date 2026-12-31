---
"@motionscript/renderer": patch
"@motionscript/renderer-native": patch
"@motionscript/server": patch
---

On a server the shaders of a 3D scene are compiled by many threads at once, where they were one after the other: a scene of many materials is there several times sooner.
