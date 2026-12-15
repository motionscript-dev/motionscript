---
"@motionscript/core": minor
"@motionscript/sdk": minor
"@motionscript/server": patch
---

`Types.fill` and `Types.stroke` take `types`, `blend: false` and `opacity: false`: what the node draws of its paint. A host offers only that, and a value resolves to it (`limitFill`), other layer types dropped. `Paint3D`'s `stroke` is one plain colour; a mesh's `fill` draws no layer opacity.

A mesh whose fill is a picture or a video now declares it, so the picture draws from the first frame and the video plays; before, a video drew black. The native renderer no longer fails a render on Windows when a video clip's temporary folder is still held as it is removed.
