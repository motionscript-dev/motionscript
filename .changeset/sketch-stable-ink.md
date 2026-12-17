---
"@motionscript/core": minor
"@motionscript/renderer": minor
---

Sketch strokes keep what was drawn as they grow: a stroke's pressure is thinned walking forward, a brushed stroke is sampled at its profile's own stops and a fixed step rather than a share of its length, its pressure reads against its weight rather than its widest, and stamp prints are spaced and sized from the weight, so points added to the end never move the ink before them. A sketch point takes a fifth value, `tilt` (0 upright to 1 flat), which `BrushIn.tilt` carries and stamp brushes lay wider and fainter. A still sketch is laid out, painted and pathed once rather than every frame, and an expression walk passes arrays of numbers through untouched.
