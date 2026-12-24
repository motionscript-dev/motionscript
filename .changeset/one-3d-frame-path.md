---
"@motionscript/renderer": minor
"@motionscript/renderer-native": minor
---

3D has one way to the canvas: every scene is lit, fogged and blended in linear HDR and tone mapped once, at the end.

- Half-transparent objects and fog mix in linear light in every scene, not only in one with `post`, so they can look lighter than before.
- `toneMapped: false`, normal and depth materials and fog keep their exact colours with `post` on.
- `ssao` darkens ambient, sky and environment light only, not a lamp's or the sun's, and not an unlit material.
- Clear glass over an empty canvas shows the page behind it, and glows over one add up.
- Averaged exports (`sampling`) blur a sky behind the scene with the lens.
- Scenes with glass, `ssr` or `ssao` cost less GPU time: opaque objects are shaded once.

`NativeRenderer` can say where a 3D scene's GPU time goes: run with `MS_GPU_TIMERS=1` and `scene3d_times(id)` lists each pass of its last draw, on a GPU with timestamp queries.
