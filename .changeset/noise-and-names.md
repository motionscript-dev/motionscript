---
"@motionscript/core": patch
"@motionscript/renderer": patch
"@motionscript/renderer-native": patch
---

The scatter, block-displace and progressive-blur effects, the value kind of the fractal noise fill and the dither that hides banding draw the same noise on every graphics card. Each looks and works as before, but its pattern is a different draw, so a pixel comparison with an older render differs. More names from other engines (`emissiveIntensity`, `castShadow`, `side`, `focalLength`, …) are answered with what to write.
