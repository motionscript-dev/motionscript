---
"@motionscript/core": patch
"@motionscript/renderer": patch
"@motionscript/renderer-native": patch
"@motionscript/browser": patch
---

A freehand sketch of hundreds of strokes is cheap to hold on screen and to go on drawing on. A browser session keeps the strokes that stay the same as a picture and draws only what changes on top: 300 strokes at 1600×900 went from about 88 ms a frame to under 10. Exports and stills draw everything, as before. `createRenderContext(storage, { live: true })` turns it on for a surface of your own.
