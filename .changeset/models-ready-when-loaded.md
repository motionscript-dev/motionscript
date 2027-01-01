---
"@motionscript/browser": minor
"@motionscript/server": minor
"@motionscript/renderer": minor
"@motionscript/renderer-native": minor
---

`prepareModel3D(file)` saves levels of detail of its large meshes in a `.glb`, for a host to call once when a model is imported. The file stays an ordinary `.glb`. A mesh of it with 2 million triangles or more, in all its copies, is then drawn as fine as its pixels show, which takes less time on the graphics card and more of its memory (25 to 30 bytes for a triangle). It is off by about a quarter of a pixel, so such a picture changes slightly. A file that wasn't prepared is drawn as before. It says which version prepared it: levels of detail of another version are made anew when the file is loaded, and `prepareModel3D(file)` replaces them, or gives the same bytes back where they are up to date.
