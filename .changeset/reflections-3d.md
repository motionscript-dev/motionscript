---
"@motionscript/core": minor
"@motionscript/renderer": minor
---

3D reflections. A flat standard or physical surface takes `mirror` (0 to 1) and reflects the scene in its plane, blurred by its roughness and faded by Fresnel and, with `mirrorFade`, by height above it; one mirror plane a scene. `Post.ssr()` (`{ type: 'ssr' }`) gives every other glossy surface screen-space reflections, falling back to the environment off screen. Scenes that use neither cost what they did.
