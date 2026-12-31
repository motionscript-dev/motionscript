---
"@motionscript/core": patch
"@motionscript/renderer": patch
"@motionscript/renderer-native": patch
"@motionscript/browser": patch
---

Flat graphics draw much faster.

- A `Graphics2D` that says the same as in the last frame is kept, so zooming a big map costs about a fifth of what it did. Turned rects and ellipses, and unturned ones with images or gradients, no longer become paths: thousands of them cost about a sixth. Outlines of curves take about a third of the time, and paths of many points about two thirds.
- Many blurs in one frame share their passes, several separate shapes under one paint no longer cost the space between them, and a shape that multiplies or screens is drawn straight onto the canvas.
- A freehand sketch of hundreds of strokes is cheap to hold on screen and to go on drawing on: 300 strokes at 1600×900 went from about 88 ms a frame to under 10, and a long `nib` stroke no longer gets slower as it grows. `createRenderContext(storage, { live: true })` turns it on for a surface of your own; exports and stills draw everything.

Edges are truer to the shape: rounded corners are no longer cut short, and paths and text that are turned are as sharp as upright ones, where they used to blur and thin lines to fade.
