---
"@motionscript/browser": minor
"@motionscript/server": minor
"@motionscript/renderer": minor
"@motionscript/renderer-native": minor
---

`prepareModel3D(file)` saves levels of detail of its large meshes in a `.glb`, for a host to call once when a model is imported. The file stays an ordinary `.glb`. The renderer doesn't draw by them yet, so nothing looks or performs any different.
