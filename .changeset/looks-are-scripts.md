---
"@motionscript/core": minor
"@motionscript/sdk": minor
"@motionscript/renderer": minor
"@motionscript/renderer-native": minor
"@motionscript/browser": minor
"@motionscript/server": minor
---

Looks written in WGSL, for the part that is yours and nothing else. Layers, coats, sheen, glass, shadows and pictures keep working around them,
a number that moves compiles nothing, and a scene without a script draws and costs what it did.

- `Lighting.shader(SOURCE, { uniforms })`, a stage's `lighting` or a material's: `fn respond` is what a surface sends back of one light,
  `fn bounce` of the light from all around, and `fn lighting` of all of it.
