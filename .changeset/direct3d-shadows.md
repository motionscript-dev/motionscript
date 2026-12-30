---
"@motionscript/renderer": patch
"@motionscript/renderer-native": patch
---

A soft box's shadow is drawn on Windows' Direct3D 12 outside a browser. Its shader was refused there, which ended the render, or the process.
