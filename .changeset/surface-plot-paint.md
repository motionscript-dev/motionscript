---
"@motionscript/core": minor
"@motionscript/sdk": minor
"@motionscript/math": minor
---

**Breaking:** `surfacePlot3d` is painted as everything else is. Its `fill` takes a gradient, which runs bottom to top of the axes' z range so one colour is one height, and a new `stroke` paints the lines across it (empty draws none, `strokeTo` animates it). `colorScale`, `meshColor`, `segments` and `floorShadow` are gone.

Migration: a stored document needs nothing: `colorScale` is read as a gradient `fill`, `meshColor` as a `stroke`, and the other two are left out. Code writes the `fill` and `stroke` itself, and gives the axes a `ground` for a shadow.

`surfacePlot3d`, `curvePlot3d`, `plotPoint3d` and `vectorArrow3d` take `materialTo`. `Paint3D.lines` takes an `opacity`, and `joined` to run a dash on through a curve in short pieces. `EQUATION_KINDS` says which variables a node's spans limit (`spans`), and `isGradientFill3D` is exported.
