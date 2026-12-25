---
"@motionscript/core": minor
"@motionscript/sdk": minor
"@motionscript/renderer": minor
"@motionscript/renderer-native": minor
"@motionscript/server": minor
---

Material layers land on `'edges'`, in `'creases'` and on `'top'`: chipped paint, dirt in corners, dust, moss and snow on any solid, mesh, model or scattered thing, with no pictures made for it. Such a layer has a `width` in metres (by default one that suits the thing), a `softness` and a `height`, and its border is broken up by noise. `{ slot: 'roughness' }` and `{ slot: 'metal' }` take what they move toward as `to`. Edges are found in the mesh itself, so it keeps its vertices and may change shape in every frame. A narrow bevel wears as the one edge it is, and meshes whose points only nearly meet wear too.

`maps: { breakup: true }` hides that pictures repeat on a large surface, and `breakupGrid` keeps the joints of bricks and tiles meeting.
