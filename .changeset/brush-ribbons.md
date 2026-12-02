---
"@motionscript/renderer": minor
"@motionscript/renderer-native": minor
"@motionscript/browser": minor
---

Strokes draw with textured brushes: `stamp` (airbrush, pencil, chalk), `bristle`, `wash`, and `stretch` and `pattern` with an image. A `shader` brush is WGSL, `fn brush(in: BrushIn) -> vec4f`, in stroke coordinates: `validateShader("brush", …)` checks one and `WGSL_PRELUDE.brush` says what it can read.
