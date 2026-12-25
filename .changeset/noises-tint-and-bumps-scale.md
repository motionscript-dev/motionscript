---
"@motionscript/core": minor
"@motionscript/renderer": minor
---

- A noise in a 3D material's `fill` tints the picture in `maps.color`, and a picture in `fill` is tinted by a noise in `maps.color`. Only one of the two was drawn before. Two pictures, or two noises, still draw `fill` alone and say so.
- A noise in `maps.normal` is as deep for its size in a scaled mesh or group as in one that isn't. A thing at a quarter of its size used to be four times as rough, so scenes that made up for that with `relief.normal` can leave it at what suits the whole size.
- A lamp's shadow map leaves out scattered copies whose shadow nobody sees, as a sun's does.
