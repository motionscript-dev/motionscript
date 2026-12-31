---
"@motionscript/renderer": patch
"@motionscript/renderer-native": patch
---

A picture in a material layer is drawn as finely as it is. It was held to 2048 pixels a side, and to 1024 with three layered scans or more, so close-ups of large scans went soft in a layer and not on a plain mesh. Two sets of up to 512 MB are kept for a material now, one of colours and one of bumps, roughness and metalness; only past that (six layers of 4096 pixels, say) are they halved. A layer's picture that gets larger while a scene runs is no longer drawn at the size it had.
