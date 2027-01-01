---
"@motionscript/core": patch
"@motionscript/renderer": patch
"@motionscript/renderer-native": patch
---

`antialias: false` on a 3D stage works: every pixel shows one place of the scene, unblended, and a preview, a still and an export of one size show the same ones. It did nothing before. `Post.outline` draws a hard line there, and with a `maxPixelRatio` below 1 the larger pixels keep their edges.
