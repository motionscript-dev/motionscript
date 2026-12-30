---
"@motionscript/renderer": patch
"@motionscript/core": patch
---

3D scenes that change every frame cost less: a buffer whose arrays stay the same is sent once however the drawables around it come and go, a scene that sends geometry is not hashed, and data textures get their mipmaps faster.
