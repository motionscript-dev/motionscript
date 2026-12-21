---
"@motionscript/core": minor
"@motionscript/renderer": minor
"@motionscript/code": minor
---

Letters stretch, skew and tilt: a letter pose takes `scaleX`/`scaleY` (on top of `scale`), `skewX`/`skewY` in degrees, and `rotationX`/`rotationY` in degrees (a turn in depth, as a node's own, in perspective from five ems away), about the letter's centre, in `letters`, Stagger in, Stagger out and Animate letters. Animate letters also takes a `style` (any of a run's fields: font, size, weight, style, letter spacing, decoration, fill, stroke, shadow) and tweens the letters it picks into it as one more run, so a size or weight sets the line again as styling the letters by hand does. A text run takes a `shadow`, cast by its letters alone, and a `Text`'s own shadow now draws on the WebGPU renderer, which dropped it. `Text` gains `change`, which retypes the text into a new string (`mode: "fade"` fades the part that differs out and the new part in instead), and `Code` gains `change`, which edits the listing into new code; the range and append commands stay.
