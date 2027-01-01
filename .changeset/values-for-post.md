---
"@motionscript/renderer": minor
"@motionscript/renderer-native": minor
---

Scripts pass values on to the post passes. A surface writes four numbers to `s.data`, a lighting calls `set_data(value)`, and a post pass reads `in.data`, or `scene_data(uv)` at another pixel. Where both write, the lighting's count. It costs a picture only in a scene where one script writes it and another reads it.

Migration: `Surface` has one more member at its end, `data: vec4f`. A script that starts from `new_surface(in)` needs no change; one that calls `Surface(...)` with every value adds `vec4f(0.0)`.
