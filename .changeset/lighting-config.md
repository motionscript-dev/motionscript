---
"@motionscript/core": minor
"@motionscript/sdk": minor
"@motionscript/renderer": minor
"@motionscript/renderer-native": minor
"@motionscript/runtime": minor
"@motionscript/geography": minor
"@motionscript/math": minor
---

**Breaking:** how a 3D surface answers light is its `lighting`, a value with settings of its own: `Lighting.realistic()`, `Lighting.toon({ ramp })` or `Lighting.unlit()`, in a document `{ "type": "toon", "ramp": … }`. It takes the place of a material's `shading` and `ramp`.

A `canvas3d` takes a `lighting` too, for everything on it that says none of its own, so one line turns a whole scene into a drawing.

Migration: format 6 rewrites stored documents. In code, `shading: "unlit"` is `lighting: Lighting.unlit()` and `shading: "toon", ramp` is `lighting: Lighting.toon({ ramp })`.
