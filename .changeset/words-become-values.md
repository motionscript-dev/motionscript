---
"@motionscript/core": minor
"@motionscript/sdk": minor
"@motionscript/renderer": minor
"@motionscript/renderer-native": minor
"@motionscript/runtime": minor
---

**Breaking:** a setting that brought settings of its own along was a word with the rest beside it. It is one value now, with a builder, and nothing at all is `null`.

- **Tone:** `Tone.agx()`, in a document `{ "type": "agx" }`, for `tone: "agx"`; `null` for `"none"`.
- **Shadows:** a stage's `shadows` is `true`, `false` or `{ quality: "low" }` (also `"high"`), and a mesh's `shadow` `true`, `false` or `{ cast, receive }`.
- **A number's format:** `format: Format.currency({ symbol: "€", fractionDigits: 2 })`, `Format.number`, `Format.percent` or `Format.pattern("#,##0 kg")`, for `format`, `customPattern`, `fractionDigits`, `grouped` and `currencySymbol`: `number.format`, `number.customPattern`, `number.fractionDigits`, `number.grouped`, `number.currencySymbol`.
- **`"none"` is `null`** in `text.textDecoration`, `text.textCase`, `number.textDecoration`, `number.textCase`, `parallax.wrap`, a video's `loop`, a glow's `tint`, a bit crush's `palette`, and a chart's `stack`, `legend`, `values`, `area`, `labelMode` and `labelPlacement`. A material's `blend: "none"` is a blend mode and stays.

Migration: a stored document needs nothing, as format 6 rewrites it. In code, write the values above. A saved theme converts wherever it is checked or compiled; `currentTheme(theme)` in the SDK, and `currentNodeStyle(style)` in core, do it on their own.
