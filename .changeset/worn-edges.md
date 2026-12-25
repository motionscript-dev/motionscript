---
"@motionscript/core": minor
"@motionscript/sdk": minor
"@motionscript/renderer": minor
"@motionscript/renderer-native": minor
"@motionscript/server": minor
---

Material layers land on `'edges'`, in `'creases'` and on `'top'`: chipped paint, dirt in corners, dust, moss and snow on any solid, mesh, model or scattered thing, with no pictures made for it. Such a layer has a `width` in metres, a `softness` and a `height`, and its border is broken up by noise. `{ slot: 'roughness' }` and `{ slot: 'metal' }` take what they move toward as `to`. Edges are measured only for a material that asks.

`maps: { breakup: true }` hides that pictures repeat on a large surface, and `breakupGrid` keeps the joints of bricks and tiles meeting.

**Breaking:** a solid's recipe has no `wear` any more, and what the modeler makes has no `wear` list.
