---
"@motionscript/core": patch
"@motionscript/renderer": patch
"@motionscript/renderer-native": patch
"@motionscript/cli": patch
---

- A drop shadow on a filled rect or ellipse shows only outside it, as CSS `box-shadow` does: a see-through fill is no longer greyed by its own shadow, and on these shapes `spread` keeps square corners square and can be negative.
- A backdrop blur reaching the frame's edge mirrors there instead of darkening.
- Tweening to a shorter list of shadows, strokes, fills, effects or filters fades the extra layers out and drops them; extra incoming layers fade in.
- `.woff` and `.woff2` fonts draw. A file that is no font is warned about instead of leaving its text blank without a word.
