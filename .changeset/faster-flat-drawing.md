---
"@motionscript/core": patch
"@motionscript/renderer": patch
"@motionscript/renderer-native": patch
"@motionscript/browser": patch
---

Draws flat graphics much faster. A `Graphics2D` that says the same as in the last frame is kept, so zooming a big map costs about a fifth of what it did. Turned rects and ellipses, and unturned ones with images or gradients, no longer become paths: thousands of them cost about a sixth. Outlines of curves take about half the time.

Edges are truer to the shape: rounded corners are no longer cut short, and paths and text that are turned are as sharp as upright ones, where they used to blur and thin lines to fade.
