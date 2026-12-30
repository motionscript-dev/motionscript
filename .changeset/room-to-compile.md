---
"@motionscript/core": patch
"@motionscript/renderer": patch
"@motionscript/browser": patch
"@motionscript/renderer-native": patch
---

A page no longer stands still for seconds while a 3D scene opens. Its shaders were all compiled at once, which left Chrome no thread to paint the page itself with; now half the computer's cores compile them. A built-in effect's shader is compiled when a clip that has it is loaded (`StorageAdapter.prepareEffect`), rather than all of them before the first frame, so a browser has room to keep a scene's compiled shaders and opens it again in a fraction of the time. Picking and outlining custom materials share one small shader, instead of compiling each material twice more. The renderer's own 2D pipelines are made when first drawn with, and a scene's custom materials are checked one by one with room for the page in between.
