---
"@motionscript/core": minor
"@motionscript/sdk": minor
"@motionscript/renderer": minor
"@motionscript/renderer-native": minor
"@motionscript/server": minor
---

**Breaking:** a layer of a 3D material is a material of its own, and where it lies is its `mask`. In place of `changes`, a layer has a `material`: `fill`, `roughness`, `metalness`, `maps` (placed by themselves), `relief`, `coat`, `sheen`, `subsurface`, `glass`, `brushed`, `film` and `emission`. With a `fill` or `maps.color` it covers what is under it; without one it changes only what it states. In place of `where`, `spread`, `pattern`, `scale`, `seed` and `picture`, it has a `mask`: `Mask.rim()`, `Mask.facing()`, `Mask.bottom()`, `Mask.noise({ scale })`, `Mask.picture(…)`, or a list where all of them say so. `MaterialLayerChange3D` is gone.

Migration: a layer that states `changes` isn't drawn, and an issue says so. Write `changes: [{ slot: "color", color: "#5b3a1a" }], where: "bottom", spread: 0.3` as `material: { fill: "#5b3a1a" }, mask: Mask.bottom({ spread: 0.3 })`, a `roughness` or `metal` slot, which went toward 1, as `material: { roughness: 1 }` or `{ metalness: 1 }`, and `amount` as the layer's `strength`.

- `Mask.edges()`, `Mask.creases()` and `Mask.top()` find chipped paint, dirt in corners, dust and snow on any solid, mesh, model or scattered thing, with no pictures made for it. They take a `width` in metres and a `softness`, their border is broken up by noise, and a layer's `height` lifts it. Edges are found in the mesh itself, so it may change shape in every frame.
- A material takes up to 64 layers, where it took 8, and a `strength` that says how solid it is where no layer lies on it, down to layers over nothing.
- A layer's pictures are drawn as finely as they are. All of a material's may take 512 MB, which is six of 4096 pixels, a layer's colour counting as one and its bumps, roughness and metalness as another. Past that they are halved, and an issue says which and to what size.
- `maps: { breakup: true }` hides that pictures repeat on a large surface, and `breakupGrid` keeps the joints of bricks and tiles meeting.
