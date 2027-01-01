---
"@motionscript/renderer": patch
"@motionscript/renderer-native": patch
---

A picture in a material layer is drawn as finely as it is. It was held to 2048 pixels a side, and to 1024 with three layered scans or more, so close-ups of large scans went soft in a layer and not on a plain mesh. A material's pictures may take 512 MB now, which is six of 4096 pixels, with a layer's colour as one and its bumps, roughness and metalness as another. Only past that are they halved, the colours or the others, whichever take more, and an issue says which and to what size. A layer's picture that gets larger while a scene runs is no longer drawn at the size it had.
