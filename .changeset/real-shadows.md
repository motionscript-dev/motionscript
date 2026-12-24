---
"@motionscript/core": minor
"@motionscript/sdk": minor
"@motionscript/renderer": minor
"@motionscript/renderer-native": minor
---

**Breaking:** a 3D light's `shadow` is `true` or `false`. `shadow: { softness, extent }` is gone, and so are `ShadowOptions3D` and `StageShadow3D`. How soft a shadow is comes from the light's new `size`: a sun's in degrees (2), a lamp's or a spot's in the scene's units (0.1). A sun lights from infinitely far away, wherever it is placed.

3D shadows are sharp where a thing touches the ground and soft where they fall far, at any scale. A sun's map is fitted to what the camera sees and all that casts into it, with up to three maps in a large scene, so shadows reach as far as the scene does, hold still, and start right under what stands on the ground.

Four lights can cast at once: those that state `shadow: true` first, then the brightest, and the scene reports an issue where one that asks gets none. In WGSL, `main_light` is the strongest sun, not the first. See-through particles cast only with `shadow: 'cast'`.

Migration: write `shadow: true` for `shadow: { softness, extent }`. Give the light a larger `size` for a softer shadow. A light that still states the object casts a shadow, with an issue that says so.
