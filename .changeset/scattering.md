---
"@motionscript/core": minor
"@motionscript/sdk": minor
"@motionscript/renderer": minor
"@motionscript/renderer-native": minor
---

`Scatter3D`, and `g.scatter(…)` in a component's drawing, cover a surface with copies: grass, pebbles, leaves, trees, rivets, books. Say what (`things`: solids, sculpted ones, meshes or models, by their `share`), on what (`on`, one `part` of it, or what the node around draws) and how densely (`density` a square metre, or a `count`).

- `size`, `turn`, `tilt`, `upright`, `sink`, `colors` and `colorVariation` make each copy differ; `slope`, `height`, `edge`, `mask` (a picture, noise, shapes), `spacing` and `clumps` say where they stand. `edge` counts eased edges too, and `spacing` holds whichever way copies are turned. `along` puts them on a line, `every` so far or side by side.
- The same on every seek and machine. More `density` adds copies and moves none, and a surface that moves, or changes a little, carries them along. `grow` plays them in from 0 to 1, and `wind` is a function of the time.
- Copies stay on the GPU and are culled for the picture and each shadow map. Far off they are drawn simpler, then fewer and wider.
- `Geo.grass(…)` is a tuft of grass to cover a lawn with.
