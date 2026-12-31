---
"@motionscript/renderer": patch
"@motionscript/renderer-native": patch
---

Reflections and bounced light found by `rays` show each copy of an instance in the colour it was given, not in white. A material whose shaders read more buffers than the GPU has room for is reported, where it ended the renderer.
