---
"@motionscript/core": minor
"@motionscript/sdk": minor
"@motionscript/renderer": minor
"@motionscript/math": patch
"@motionscript/geography": patch
"@motionscript/biology": patch
---

**Breaking:** every call of `Graphics3D` takes one object: the material's values, `material`, and the place (`position`, `rotation`, `scale`, …) side by side. `shape` is now `mesh`.

Migration:

- `g.mesh(geometry, material, transform)` is `g.mesh(geometry, { material, ...transform })`.
- `g.shape(geometry, options)` is `g.mesh(geometry, options)`.
- `g.instances(geometry, material, places, { colors, transform })` is `g.instances(geometry, { instances: places, material, colors, ...transform })`.
- `g.points(geometry, material, transform)` is `g.points(geometry, { material, ...transform })`, and takes `fill` and `opacity` now.
- In `line` and `particles`, `transform: { position }` is `position`, as `sprite`, `model` and `volume` have it already.

A call written the old way throws an error that says how to write it now. A misspelled word in any of them is told as an issue: "A mesh has no `roughnes`: did you mean `roughness`?".
