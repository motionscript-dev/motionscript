---
"@motionscript/core": minor
"@motionscript/sdk": minor
"@motionscript/renderer": minor
"@motionscript/renderer-native": minor
---

**Breaking:** every 3D light is an `ambient`, `sun`, `sky`, `lamp`, `spot`, `softBox` or `shader`, with the same fields on a stage's `lights` and in `ctx.light(light)`, which takes no placement of its own any more. `directional`, `hemisphere`, `point` and `area` are gone, and so is `decay`.

- **Strength:** `intensity` is on one scale, where 1 lights a white card facing the light to page white: anywhere for a sun, a sky and an ambient light, at the `target` of a spot and a soft box whatever their distance and size, and one metre from a lamp. A light takes a `temperature` in kelvin.
- **Shadows:** `sun`, `lamp`, `spot` and `softBox` cast one unless they say `shadow: false`. Four can cast at once: those that state `shadow: true` first, then the brightest, and an issue says where one that asks gets none.
- **Softness:** it comes from the light's new `size`, a sun's in degrees and a lamp's or a spot's in metres, and a `softBox`'s from its `width` and `height`. `shadow: { softness, extent }`, `ShadowOptions3D` and `StageShadow3D` are gone.
- **A mesh's `shadow` has no default.** Unset, it casts and receives as before, but for what light comes from: a mesh that glows, or is see-through, doesn't block a lamp inside it, and a sky dome blocks nothing. `true` casts whatever the mesh is, and see-through particles cast only with `shadow: { cast: true }`. This is `box3d.shadow`, `capsule3d.shadow`, `circle3d.shadow`, `cone3d.shadow`, `cylinder3d.shadow`, `extrude3d.shadow`, `group3d.shadow`, `instances3d.shadow`, `lathe3d.shadow`, `line3d.shadow`, `mesh3d.shadow`, `model3d.shadow`, `plane3d.shadow`, `points3d.shadow`, `polyhedron3d.shadow`, `ring3d.shadow`, `sphere3d.shadow`, `sprite3d.shadow`, `torus-knot3d.shadow`, `torus3d.shadow`, `tube3d.shadow`.
- **In WGSL** `main_light` is the strongest sun, or without one the strongest lamp, spot or soft box, where it was the first sun. It and `light_at` are on the lights' scale.

Migration: a light that still states a `shadow` object casts a shadow, with an issue that says so. The rest is written anew:

- `{ type: "directional" }` at a position is `{ type: "sun", orbit, elevation }`, `hemisphere` is `sky`, `point` is `lamp`, `area` is `softBox`.
- Divide a sun's, a sky's or an ambient light's `intensity` by 3.14. Give a spot and a soft box what they should light their target to, and a lamp what it gives a metre away.
- `shadow: { softness, extent }` is `shadow: true`, with a larger `size` for a softer one. Give a `softBox` that must not cast `shadow: false`.

What is new:

- Shadows are sharp where a thing touches the ground and soft where they fall far, at any scale. A sun's reaches as far as the scene does, in up to three maps, and holds still.
- A `softBox` shows as a rectangle in whatever shines, crisp in polished metal and spreading as the surface gets rougher, and lights toon materials, WGSL surfaces, fog and volumes too.
- A scene can have 256 lights. More than 16 are for lamps and spots without a shadow of their own, and a point costs only the ones that reach it: give each a `distance`.
- A light takes `only`, the nodes it lights by their `key` or `id`: `{ type: "spot", only: ["hero"] }`.
- A lamp shut in a closed lit mesh and a `softBox` half inside a wall report an issue. `Geo.gpu` takes the `bounds` its vertices stay in, for its shadows.
