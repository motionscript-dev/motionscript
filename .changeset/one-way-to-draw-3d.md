---
"@motionscript/core": minor
"@motionscript/sdk": minor
"@motionscript/renderer": minor
"@motionscript/renderer-native": minor
"@motionscript/math": patch
---

**Breaking:** every call of `Graphics3D` takes one object: the material's values, `material`, and the place (`position`, `rotation`, `scale`, …) side by side. `shape` is now `mesh`. A line's `weight` above 1 used to be ignored and now shows: `Line3D` and `Paint3D.lines` draw round bars with joined corners and round caps where they drew square ones.

Migration: a stored document needs nothing but a lower `weight` on a `line3d` that should be thinner. In code:

- `g.mesh(geometry, material, transform)` is `g.mesh(geometry, { material, ...transform })`, and `g.shape(geometry, options)` is `g.mesh(geometry, options)`.
- `g.instances(geometry, material, places, { colors, transform })` is `g.instances(geometry, { instances: places, material, colors, ...transform })`.
- `g.points(geometry, material, transform)` is `g.points(geometry, { material, ...transform })`, and takes `fill` and `opacity` now.
- In `line` and `particles`, `transform: { position }` is `position`, as `sprite`, `model` and `volume` have it already.
- Set `weight: 1` on a `g.line` that should stay thin.

A call written the old way throws an error that says how to write it now.

3D lines have a real width. `Graphics3D.line` takes a 2D stroke's words: `weight`, `cap`, `startCap`, `endCap`, `join`, `miterLimit`, `dash`, `dashOffset`, and any `fill`. `weightUnit` says what the weight is counted in: `"px"` (the default) is as thick at any distance, and `"m"` is a round bar in the scene, which is lit, casts shadows and is never drawn thinner than a pixel. The `stroke` of a `Line3D` and of every 3D component is counted in millimetres where it has no `weightUnit`.
