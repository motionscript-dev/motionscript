---
"@motionscript/core": minor
"@motionscript/sdk": minor
"@motionscript/math": minor
"@motionscript/docs": minor
---

**Breaking:** `axes3d` is an object in a `canvas3d`, not a viewport of its own. It is made of what a mesh is (`fill`, `material`, `roughness`, `materialTo`…), lit by the scene around it, and several graphs can share one scene. `color` is its `fill`, and `gridStroke` takes the place of `grid` and `gridLineColor`. `surfacePlot3d` is painted as everything else is: a gradient in its `fill` runs bottom to top of the axes' z range, so one colour is one height, and a new `stroke` paints the lines across it. Its `colorScale`, `meshColor`, `segments` and `floorShadow` are gone.

Twelve parts that another one draws are gone too: `numberPlane` (an `axes2d` with a `gridStroke`), `latexMatrix` (a `latex` with a `bmatrix`), `pentagon`, `hexagon` and `octagon` (a `polygon`, which is regular rather than stretched to its box), `torus-knot3d` (a `mesh3d` of `Solid.torusKnot()`), `tracedPath` (a `functionPlot` with `domainTo`), `dropLines`, `angleMark`, `networkGraph`, `sampleSpace` and `radialChart` (shapes of your own).

Migration: formats 5 and 6 rewrite stored documents: an older `axes3d` goes into a `canvas3d` that keeps its id, its place, its camera and its commands, with the graph inside it as `<id>-graph`, and the first six parts above become what draws them now. A stored `surfacePlot3d` has its `colorScale` read as a gradient `fill` and its `meshColor` as a `stroke`. A stored `tracedPath`, `dropLines`, `angleMark`, `networkGraph`, `sampleSpace` or `radialChart` has to be drawn another way. Code puts the axes in a `Canvas3D` itself, and gives that the size, the camera and the lights.

`axes2d` takes what `numberPlane` had: `gridStroke`, `minorStroke`, `minorDivisions`, `matrix`, `warp` and `ghost`, with `transformTo` and `warpTo`. It draws no grid until it has a `gridStroke`. Marks that follow another node (braces, brackets, arrows to it) also fit one stretched along one axis.
