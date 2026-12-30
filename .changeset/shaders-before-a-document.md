---
"@motionscript/core": minor
"@motionscript/browser": minor
"@motionscript/renderer": minor
---

A document can have its shaders compiled before it is opened. `session.shaderList()` says what a session has been drawn with, as data to keep; `engine.prepareShaders(list, { idle, signal })` has it all compiled, from a page that lists documents or one that is still loading this one, so the first frame of a heavy 3D scene doesn't wait seconds for it. A list is of use to the same build of the engine alone; another one prepares nothing from it.

`controller.waitsFor()` says what holds up the frame to come, files or shaders, and how many of them are there, for a host that shows progress. 3D shaders are compiled longest first, and those only a mirrored object would need are no longer compiled for every scene.
