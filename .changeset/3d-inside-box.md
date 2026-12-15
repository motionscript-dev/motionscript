---
"@motionscript/core": minor
---

3D components can hold other nodes by size. A `component3d` spec's new `inside` field answers the room it keeps for its children (`{ width, height, depth, center? }`), and a size entry written as the new `Types.extent` takes `"fill"`: it spans the parent's inside box on its axis, followed live, so resizing the parent (a `resizeTo`, a tween, a binding) resizes the child the same frame. A field always reads the number. On a filled axis a child sits on the box's centre. `to({ width: "fill" })` moves to the live size and fills from there. `Box3D` and `Plane3D` sizes are extents and take `"fill"`; hosts see them as kind `"extent"` with an `axis`. New types in the SDK: `Inside3D`, `Extent3D`, `Axis3D`, `ExtentOptions`.
