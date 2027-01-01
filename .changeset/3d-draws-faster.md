---
"@motionscript/core": patch
"@motionscript/renderer": patch
"@motionscript/renderer-native": patch
---

Big 3D scenes draw much faster, with the same picture.

- What stays the same is sent, placed and measured once: a list of `instances`, a mesh's triangles and UVs under points that move, a node that stands still, a sky written as a shader that reads no time. 32 or more equal meshes drawn one by one become one draw.
- `instances` leaves out the copies that neither the picture, a mirror, a shadow nor indirect light can show, and what lies hidden behind something opaque isn't shaded first. A forest of 2,400 trees at 1080p takes 12 ms of the GPU for 21.
- A `Mat.shader` with `fn vertex` says how far it moves a point with `reach`: copies are only left out where it does, and one stated too small cuts them off at the picture's edge. It is counted in the mesh's own units, also where the mesh is scaled.
- Asking where 3D nodes are (`getNodeBoxes`, `pickNode`, `projectNode3D`) no longer measures every vertex and every copy again each time.

A list of `instances`, an array of points and a path's commands count as the same while they are the same objects. Give a new one when something in it changes, rather than changing one that was drawn; `Geo.buffer` has `revision` for an array you write into.
