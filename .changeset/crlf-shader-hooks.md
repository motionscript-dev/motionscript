---
"@motionscript/renderer": patch
"@motionscript/renderer-native": patch
"@motionscript/renderer-native-win32-x64-msvc": patch
---

Fixes a crash of the Windows native renderer (`mesh.wgsl changed under a hook`) on any 3D material written in WGSL (`material: { type: "surface", source, language: "wgsl" }`, what `Mat.shader` builds) and on 3D outlines: a still, a render or an export of such a scene failed on Windows only. The published Windows build compiled its shaders in with Windows line endings, which the code that hooks an author's functions into the mesh shader did not match. The hooks now read either line ending, and the repository checks shader sources out with `\n` on every platform.
