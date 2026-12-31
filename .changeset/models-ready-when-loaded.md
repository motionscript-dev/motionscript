---
"@motionscript/browser": minor
"@motionscript/server": minor
"@motionscript/renderer": minor
"@motionscript/renderer-native": minor
---

`prepareModel3D(file)` saves in a `.glb` what its large meshes are drawn by, for a host to call once when a model is imported. A model of 8 million triangles is then on the screen in 1.5 seconds instead of 4, for a file 0.6 times larger. The file stays an ordinary `.glb`.
