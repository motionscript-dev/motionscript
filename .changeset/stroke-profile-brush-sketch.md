---
"@motionscript/core": minor
"@motionscript/sdk": minor
"@motionscript/renderer": minor
---

A stroke can vary in width and be drawn with a brush. `profile` sets how thick it is along its path (a preset, a list of widths or stops that ease without overshooting), and `brush` (`Brushes.nib`, `rough`, `stretch`, `pattern`, `scatter`, `stamp`, `bristle`, `wash`, `shader`) sets how the band is drawn. Both tween, and a brush's images are declared with the stroke's fills. Shader packs gain a `brush` scope for `Brushes.shader(pack, ...)`.

A new `sketch` node holds a freehand drawing: named pens, and strokes through points with pressure, drawn as smooth paths whose width follows the pressure, revealed by ink length or recorded time, with erasers that cut what was drawn before.
