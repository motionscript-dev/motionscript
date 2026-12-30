---
"@motionscript/core": patch
---

Asking where 3D nodes are (`getNodeBoxes`, `pickNode`, `projectNode3D`) no longer measures every vertex and every copy again each time: a mesh's size is kept with its positions, and that of `instances` with the array of placements it was given. An array changed in place after it was drawn is taken to hold what it held; give a new one instead.
