---
"@motionscript/core": minor
"@motionscript/sdk": minor
"@motionscript/renderer": minor
"@motionscript/renderer-native": minor
---

A layer of a 3D material is a material now. In place of `changes`, write `material: { fill, roughness, metalness, … }`, with pictures of its own (`maps`, placed by themselves), `coat`, `sheen`, `subsurface`, `glass`, `brushed`, `film` and `emission`. With a `fill` or `maps.color` it covers what is under it; without one it changes only what it states, so scratches are `material: { roughness: 0.8 }`. The new `strength` of a material says how solid it is where no layer lies on it, down to layers over nothing. `MaterialLayerChange3D` is gone, and `LayerMaterial3D` is what a layer takes.
