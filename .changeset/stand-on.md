---
"@motionscript/core": minor
"@motionscript/sdk": minor
"@motionscript/renderer": minor
"@motionscript/renderer-native": minor
---

Any 3D node, and any drawing such as `g.mesh`, can stand `on` something: `on: { node: "land" }` goes straight down from its `position` until its lowest point touches, whatever its turn and size. `upright`, `sink`, `part` and `dir` say how, and a `geometry` or a model's `src` can stand in for the node.
