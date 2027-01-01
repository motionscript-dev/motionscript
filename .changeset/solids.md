---
"@motionscript/core": minor
"@motionscript/sdk": minor
"@motionscript/renderer": minor
"@motionscript/renderer-native": minor
"@motionscript/runtime": minor
"@motionscript/browser": minor
"@motionscript/server": minor
"@motionscript/cli": minor
"@motionscript/math": patch
---

**Breaking:** the shape descriptors of 3D geometry (`Geo.box()`, `{ type: "box" }` and the like) are gone; `Solid` takes their place. Some shapes look different, listed below. `evaluateRoundedBox`, `evaluateEllipsoid`, `evaluateExtrude`, `segmentsOf`, `cylinderRadii`, `sphereRadii` and `resolveBevel3D` are gone: the renderer makes every shape itself.

Migration: replace `Geo.box(…)` with `Solid.box(…)`, and so for each shape. `Geo` keeps `buffer`, `parametric`, `edges`, `wireframe`, `model` and `gpu`. A stored geometry `{ type: "box", width: 2 }` becomes `{ type: "solid", v: 1, root: "a", nodes: { a: { op: "box", width: 2 } } }`. The node types (`box3d`, `sphere3d`, …) stay as they are.

`Solid` builds 3D objects out of shapes: a value whose methods cut, join, repeat, bend, bevel and hollow it, each giving a new one.

- A mesh takes `parts`, a material for each named part of its geometry: `Box3D({ fill: "white", parts: { top: { fill: "red" } } })`. What a part leaves out comes from the mesh. The faces of a single shape have names by themselves; name them with `faces` to keep them through further steps. `Instances3D` takes `parts` too.
- `solid.cutaway({ axis, at })` cuts it open along a plane, and the faces that opens are the part `"cut"`.
- A `Solid.tube` (and `tube3d`) takes a radius at each end, `radius: [0.06, 0.02]`, for legs, horns and branches. 0 ends in a point.
- `box3d` takes `cornerStyle`: `"rounded"` (the default) or `"angled"`, which cuts its edges and corners flat.
- `Callout3D` is a dot, a line and a few words on a point of its parent, or of one named part of it. They stay the same size on screen, and dim where something hides the dot.
- What is wrong with a solid is told where it is drawn, by step and field in the words it was built with (`subtract > cut 2: window (box), height: …`), and `motionscript check` lists it.
- `motionscript review --glb model.glb` and `ServerStage3D.glb()` write a 3D stage's meshes for another 3D program, each named part with a material of its own. What glTF has no word for is told.

What looks different:

- `Lathe3D` has a sharp edge where its profile turns by 75 degrees or more, or a point is given twice; give it more points there, or `smooth: true` for a curve through them all. It has 32 sides unless `segments` says otherwise (it had 12), and a picture is spread by the length of its profile, not by its points.
- A lathe whose profile ends away from the axis is closed there, and so is a partial `sweep` of a sphere, torus or lathe; `capped: false` leaves them open.
- The first of `Tube3D`'s `segments` counts from one point to the next, not along the whole tube: divide it by how many gaps the points have.
- A size below 0 and an `Extrude3D` of `depth: 0` draw nothing, a `sweep` stays between 0 and 360, and a `Torus3D` as thick as its `radius` is drawn just thinner than that.
- An outline that crosses itself or another is filled by the non-zero rule.
- Pictures, patterns and brushed metal run on over a bevel all the way round a cylinder, cone, tube or turned form.

Solids that are cut, joined, repeated or bent are made by the modeler, a WebAssembly file of its own (`ms_model.wasm`, about 475 KB gzipped) that a page loads when a frame first needs it, from beside `@motionscript/renderer`'s module or from `modelerWasmUrl`. Node has it in the addon.
