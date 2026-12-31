---
"@motionscript/core": minor
"@motionscript/renderer": minor
"@motionscript/renderer-native": minor
---

A `Post.shader` reads what is at each pixel: `in.normal`, `in.object`, `in.material`, `in.shadow` and `in.motion`, and of any other pixel `scene_normal(uv)`, `scene_object(uv)`, `scene_material(uv)`, `scene_shadow(uv)` and `scene_motion(uv)`.
