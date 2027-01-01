---
"@motionscript/core": minor
"@motionscript/sdk": minor
"@motionscript/renderer": minor
"@motionscript/renderer-native": minor
---

A `Gpu.sim` or `Gpu.program` can ask about a surface: `inputs: { surfaces: { land: { node: "hills" } } }` gives its kernels `nearest_land(p, reach)` and `trace_land(origin, dir)`, so that things roll, fall and drape over a mesh. A geometry or a model's `src` can be the surface too. It may move and turn while the simulation runs.
