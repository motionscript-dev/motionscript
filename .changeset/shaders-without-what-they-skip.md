---
"@motionscript/renderer": patch
"@motionscript/renderer-native": patch
---

3D shaders compile about a quarter faster for a scene of rich materials: each pipeline is given only the code it runs, without the branches its materials close and the functions nothing calls. The pictures are the same.
