---
"@motionscript/core": patch
---

Playback no longer stands still two seconds before a 3D scene it has not shown yet. It waited there for the shaders of that scene, which takes up to three seconds the first time a machine compiles them; now they are compiled beside the frames before it, from four seconds ahead.
