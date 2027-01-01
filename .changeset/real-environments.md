---
"@motionscript/core": minor
"@motionscript/sdk": minor
"@motionscript/renderer": minor
"@motionscript/renderer-native": minor
---

**Breaking:** the studio that lights a 3D scene is another one: a photo studio painted from panels of light, in place of a flat grey room, and it lights more. `EnvironmentData3D.preset` is gone.

Migration: write `Env.studio()` for `{ preset: "studio" }`; a stored `{ type: "studio" }` keeps working. Where a scene is now too bright, dim it with `intensity`, or drop the stage's own `lights`.

- `Env.studio()` takes a `layout` (`"product"`, `"portrait"`, `"rim"`, `"bright"`), or your own `panels`, `floor` and `backdrop`. Panels animate.
- `Env.image(src, { sun: true })` takes the sun out of a sky and lights with it as a sun that casts shadows. A sky without one says so.
- Matt surfaces have a light and a dark side, as diffuse light comes from the whole environment and not from its blurriest reflection. A coat reflects it at its own roughness.
- Changing from one environment to another crosses them over.
- An `.exr` sky with infinite or NaN pixels lights as it should.
