---
"@motionscript/core": minor
"@motionscript/renderer": minor
"@motionscript/browser": minor
---

A frame is never shown without a user shader it names. While a WGSL fill, effect, brush, 3D material, sky, fog or post pass is still compiling, the browser surface keeps the last complete frame instead of drawing one with that part missing (a black mirror, an invisible mesh), and playback holds its clock (and its audio) on it until the shader is ready. Playback also records the first frame of a track starting within 2 s ahead of time, so its shaders compile before the cut and the hold is rare. New: `CanvasRenderContext2D.framePending()` and `lookaheadContext()`, `Ticker.hold(ready)`.
