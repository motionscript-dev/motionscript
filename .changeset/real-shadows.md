---
"@motionscript/core": minor
"@motionscript/sdk": minor
"@motionscript/renderer": minor
"@motionscript/renderer-native": minor
---

**Breaking:** a 3D light's `shadow` is `true` or `false`. `shadow: { softness, extent }` is gone, and so are `ShadowOptions3D` and `StageShadow3D`. How soft a shadow is comes from the light's new `size`: a sun's in degrees (2), a lamp's or a spot's in the scene's units (0.1). A sun lights from infinitely far away, wherever it is placed.

3D shadows are sharp where a thing touches the ground and soft where they fall far, at any scale. A sun's map is fitted to what the camera sees and all that casts into it, with up to three maps in a large scene, so shadows reach as far as the scene does, hold still, and start right under what stands on the ground.

Four lights can cast at once: those that state `shadow: true` first, then the brightest, and the scene reports an issue where one that asks gets none. In WGSL, `main_light` is the strongest sun, not the first. See-through particles cast only with `shadow: 'cast'`.

**Breaking:** a 3D object's `shadow` has no default. Unset, it casts and receives as before, but for what light comes from: a mesh that glows, or is see-through, doesn't block a lamp or spot inside it, and a sky dome blocks nothing. `true` now casts whatever the mesh is. This is `box3d.shadow`, `capsule3d.shadow`, `circle3d.shadow`, `cone3d.shadow`, `cylinder3d.shadow`, `extrude3d.shadow`, `group3d.shadow`, `instances3d.shadow`, `lathe3d.shadow`, `line3d.shadow`, `mesh3d.shadow`, `model3d.shadow`, `plane3d.shadow`, `points3d.shadow`, `polyhedron3d.shadow`, `ring3d.shadow`, `sphere3d.shadow`, `sprite3d.shadow`, `torus-knot3d.shadow`, `torus3d.shadow`, `tube3d.shadow`.

A lamp inside a closed lit mesh reports an issue, and so does a `shadow` that is none of its values, which then counts as unset. `Geo.gpu` takes the `bounds` its vertices stay in, for its shadows.

Migration: write `shadow: true` for `shadow: { softness, extent }`. Give the light a larger `size` for a softer shadow. A light that still states the object casts a shadow, with an issue that says so.
