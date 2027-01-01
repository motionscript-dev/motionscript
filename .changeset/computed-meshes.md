---
"@motionscript/core": minor
"@motionscript/sdk": minor
"@motionscript/renderer": minor
"@motionscript/runtime": patch
"@motionscript/math": patch
---

**Breaking:** meshes you compute come out right without switches. `computeNormals`, `staticData` and `vertexColors` are gone: a lit mesh without normals has them worked out, one with colours is drawn in them, and the same arrays are sent to the GPU once.

Migration: delete the three words. A mesh whose `color` should not show: leave `color` out. In `Geo.parametric`, `revision: n` is `changes: [n]`; `Geo.buffer` keeps `revision`, for an array you write into.

- `Geo.parametric({ changes: [height, seed], … })` works a surface out again only when one of those values changes. Without `changes` it is worked out every frame, as before.
- A component that builds the same buffer every frame sends it once.
- A parametric surface with `changes` can be measured, so it can be picked and framed like any mesh. `Geo.buffer` takes `bounds`, the box it is picked and measured by, where that is not the box of its vertices.
- A mesh with an index past its end, or a corner that isn't a number, draws without the bad triangles and with an issue.
