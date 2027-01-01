---
"@motionscript/renderer": minor
"@motionscript/renderer-native": minor
"@motionscript/cli": minor
---

A still or a render of a 3D scene starts sooner. The shaders a frame needs are compiled side by side, and only those it needs, where many were compiled one after another and others for nothing. The command keeps what Vulkan's driver compiled in `$MOTIONSCRIPT_HOME/pipelines`, so the next run of the same scene doesn't compile it again. A changed shader or driver is compiled anew, and the folder can be deleted at any time. Another program that draws with the engine in Node names a folder of its own in `MS_PIPELINES`.

On Windows the engine asks Vulkan for a GPU first, and Direct3D 12 only where Vulkan has no discrete one, which saves a third of a second at each start.
