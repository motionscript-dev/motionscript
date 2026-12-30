---
"@motionscript/core": minor
"@motionscript/sdk": minor
"@motionscript/math": minor
"@motionscript/charts": minor
"@motionscript/docs": minor
---

**Breaking:** `axes3d` is an object in a `canvas3d`, no longer a viewport of its own. It is made of what a mesh is (`fill`, `material`, `roughness`, `materialTo`…), lit by the scene around it, and several graphs can share one scene. `color` is its `fill`, and `gridStroke` takes the place of `grid` and `gridLineColor`.

Migration: a stored document needs nothing. Format 5 puts each older `axes3d` in a `canvas3d` that keeps its id, its place, its camera and its commands, with the graph inside it as `<id>-graph`. Code puts the axes in a `Canvas3D` itself, and gives that the size, the camera and the lights.

`axes2d` takes what `numberPlane` had: `gridStroke`, `minorStroke`, `minorDivisions`, `matrix`, `warp` and `ghost`, with `transformTo` and `warpTo`. It draws no grid until it has a `gridStroke`.

**Breaking:** twelve parts that another one draws are gone: `numberPlane` (an `axes2d` with a `gridStroke`), `latexMatrix` (a `latex` with a `bmatrix`), `pentagon`, `hexagon` and `octagon` (a `polygon`, which is regular rather than stretched to its box), `torus-knot3d` (a `mesh3d` of `Solid.torusKnot()`), `tracedPath` (a `functionPlot` with `domainTo`), `dropLines`, `angleMark`, `networkGraph`, `sampleSpace` and `radialChart` (shapes of your own). So is `frame` on a node reference: ask it `toHere` and `fromHere`.

Migration: format 6 turns the first six into what draws them now. A stored `tracedPath`, `dropLines`, `angleMark`, `networkGraph`, `sampleSpace` or `radialChart` has to be drawn another way.
