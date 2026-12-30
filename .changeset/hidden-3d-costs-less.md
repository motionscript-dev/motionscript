---
"@motionscript/renderer": patch
"@motionscript/renderer-native": patch
---

3D scenes with many copies draw faster, with the same picture. `instances` leaves out the copies that neither the picture, a mirror, a shadow nor indirect light can show, and where much lies hidden behind something opaque, it is no longer shaded first. A forest of 2,400 trees at 1080p takes 12 ms of the GPU for 21.

A `Mat.shader` with `fn vertex` says how far it moves a point with `reach`: copies are only left out where it does, and one stated too small cuts them off at the picture's edge. It is counted in the mesh's own units, as documented, also where the mesh is scaled.
