---
"@motionscript/core": minor
"@motionscript/sdk": minor
"@motionscript/renderer": minor
"@motionscript/renderer-native": minor
"@motionscript/runtime": minor
"@motionscript/charts": minor
"@motionscript/geography": minor
---

**Breaking:** a setting that brought settings of its own along was a word with the rest beside it. It is one value now, with a builder, and nothing at all is `null`.

- **Tone:** `Tone.agx()`, in a document `{ "type": "agx" }`, for `tone: "agx"`; `null` for `"none"`.
- **Where a material layer lies:** `mask: Mask.edges({ width: 0.01 })`, or a list where all of them say so, `[Mask.bottom(), Mask.noise({ scale: 3 })]`, for `where`, `pattern`, `spread`, `width`, `softness`, `scale`, `seed` and `picture`. `height` stays the layer's.
- **Shadows:** a stage's `shadows` is `true`, `false` or `{ quality }`, and a mesh's `shadow` `true`, `false` or `{ cast, receive }`.
- **Fog and surroundings** are the same values on a stage and on `ctx.fog` and `ctx.environment`: `Fog.distance`, `Fog.thick`, `Fog.volume` (for `Fog.linear` and `Fog.exp`), `Env.studio`, `Env.image`, `Env.shader`. `null` is clear air, or nothing all around.
- **A number's format:** `format: Format.currency({ symbol: "€", fractionDigits: 2 })`, `Format.number`, `Format.percent` or `Format.pattern("#,##0 kg")`, for `format`, `customPattern`, `fractionDigits`, `grouped` and `currencySymbol`: `number.format`, `number.customPattern`, `number.fractionDigits`, `number.grouped`, `number.currencySymbol`.
- **`"none"` is `null`** in `text.textDecoration`, `text.textCase`, `number.textDecoration`, `number.textCase`, `parallax.wrap`, a video's `loop`, a glow's `tint`, a bit crush's `palette`, `finish`, `variant`, a solid's `along` `align`, and a chart's `stack`, `legend`, `values`, `area`, `labelMode` and `labelPlacement`. A material's `blend: "none"` is a blend mode and stays.

Migration: format 6 rewrites stored documents. In code, write the values above. A saved theme converts wherever it is checked or compiled; `currentTheme(theme)` in the SDK, and `currentNodeStyle(style)` in core, do it on their own.
