---
"@motionscript/core": minor
"@motionscript/sdk": minor
"@motionscript/renderer": minor
"@motionscript/renderer-native": minor
---

**Breaking:** `EnvironmentData3D.preset` is gone; use `Env.studio()`. The studio looks different, and lights more, than the grey room it replaces.

Migration: replace `{ preset: 'studio' }` with `Env.studio()`. A stored `{ type: 'studio' }` environment keeps working; dim it with `intensity`, or drop the stage's own `lights`, where a scene is now too bright.

3D environments light like real ones.

- `Env.studio()` and the stage's `{ type: 'studio' }` are a photo studio painted from panels of light, in place of the flat grey room: `layout` (`product`, `portrait`, `rim`, `bright`), or your own `panels`, `floor` and `backdrop`. Panels animate.
- `Env.image(src, { sun: true })` takes the sun out of a sky and lights with it as a directional light that casts shadows; a sky without one reports `environment:sun:<src>`.
- Diffuse light comes from nine spherical-harmonic colours, not the roughest reflection, so matt surfaces have a light and a dark side.
- Changing from one environment to another crosses them over.
- `validateDocument` names a studio's bad colours, sizes, positions and softness, a `sun` that is no boolean, and the old `preset`.
- An `.exr` sky with infinite or NaN pixels lights as it should.
- Clearcoat reflects the environment at its own roughness, not the base's.
