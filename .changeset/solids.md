---
"@motionscript/core": minor
"@motionscript/sdk": minor
"@motionscript/renderer": minor
"@motionscript/renderer-native": minor
"@motionscript/browser": minor
"@motionscript/server": minor
"@motionscript/runtime": minor
"@motionscript/cli": minor
"@motionscript/math": patch
"@motionscript/geography": patch
---

**Breaking:** the shape descriptors of 3D geometry (`Geo.box()`, `{ type: "box" }` and the like) are gone; `Solid` takes their place. Some shapes look different, listed below.

Migration: replace `Geo.box(…)` with `Solid.box(…)`, and so for each shape. A stored geometry `{ type: "box", width: 2 }` becomes `{ type: "solid", v: 1, root: "a", nodes: { a: { op: "box", width: 2 } } }`. A `Lathe3D` that should stay round at such an edge needs more points there, or `smooth: true`; an open partial sweep takes `capped: false`; divide the first of a `Tube3D`'s `segments` by how many gaps its points have.

`Solid` builds 3D objects out of shapes. It is a value whose methods each give a new one, and it takes the place of the shape descriptors in `Geo`.

- `Geo.box(…)`, `Geo.sphere(…)` and the other shapes are `Solid.box(…)`, `Solid.sphere(…)`. `Geo` keeps `buffer`, `parametric`, `edges`, `wireframe`, `model` and `gpu`.
- `evaluateRoundedBox`, `evaluateEllipsoid`, `evaluateExtrude`, `segmentsOf`, `cylinderRadii`, `sphereRadii` and `resolveBevel3D` are gone: the renderer makes every shape itself.
- A mesh takes `parts`, a material for each named part of its geometry: `Box3D({ fill: "white", parts: { top: { fill: "red" } } })`. What a part leaves out comes from the mesh.
- `Graphics3D.shape(solid, options)` draws any geometry with the flat options `box` and the others take.
- `Callout3D` is a dot, a line and a few words on a point of its parent, or of one named part of it. They stay the same size on screen, and dim where something hides the dot.
- `solid.cutaway({ axis, at })` cuts it open along a plane, and the faces that opens are the part `"cut"`.

What looks different:

- `Lathe3D` has a sharp edge where its profile turns by 75 degrees or more, or a point is given twice; it looks round at the rest, as before. It has 32 sides unless `segments` says otherwise (it had 12). `smooth: true` draws a curve through its points.
- A lathe whose profile ends away from the axis is closed there, and so is a partial `sweep` of a sphere, torus or lathe; `capped: false` leaves them open.
- The first of `Tube3D`'s `segments` counts from one point to the next, not along the whole tube.
- A size below 0 draws nothing.

Solids that are cut, joined, repeated or bent are made by the modeler, a WebAssembly file of its own (`ms_model.wasm`, 300 KB gzipped) that a page loads when a frame first needs it. It resolves beside `@motionscript/renderer`'s module, as the renderer's own does; `modelerWasmUrl` on every entry of `@motionscript/browser` that draws says where else it is. Node has it in the addon.

What is wrong with a solid is told where it is drawn, by step and field in the words it was built with (`subtract > cut 2: window (box), height: …`), and `motionscript check` lists it, with everything else a sampled frame could not draw. `engine.layout()` has it as `issues` of each frame.

`motionscript review --glb model.glb` and `ServerStage3D.glb()` write a 3D stage's meshes for another 3D program, each named part with a material of its own. `sceneParts3D` takes its lookups as one object, `{ models, solids }`.
