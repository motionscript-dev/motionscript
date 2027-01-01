---
"@motionscript/core": patch
"@motionscript/renderer": patch
"@motionscript/renderer-native": patch
"@motionscript/browser": patch
"@motionscript/server": patch
---

3D scenes come up sooner, and playback doesn't stop at a cut to one.

- Each material's shader holds only the code it runs, and the first frame compiles nothing it doesn't use. A material with shadows compiles in about half the time, and on Direct3D 12 a scene is there in less than half of it.
- A 3D scene that has not been shown yet is compiled beside the frames before it, from four seconds ahead, surfaces written in WGSL included (`StorageAdapter.prepare3D`).
- A page stays responsive while a scene opens: half the computer's cores compile it. A server uses many threads, where it compiled one shader after the other.
- A built-in effect's shader is compiled when a clip that has it is loaded (`StorageAdapter.prepareEffect`), not all of them before the first frame, so a browser has room to keep a scene's compiled shaders and opens it again in a fraction of the time.
- Two renderers on one device no longer take pipelines from under each other, which could stop one with "parameter 1 is not of type 'GPURenderPipeline'".
- The renderer is a smaller download, as its shaders are built in without their comments and indentation.
