---
"@motionscript/core": patch
"@motionscript/renderer": patch
"@motionscript/renderer-native": patch
---

Draws big scenes much faster. A list of `instances` that stays the same is sent and placed once, 32 or more equal meshes drawn one by one become one draw, and a path that stays the same is read once.

An `instances` list or a path's commands count as the same while they are the same objects: give a new list when a copy moves, rather than changing one that was drawn.
