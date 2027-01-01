---
"@motionscript/renderer": patch
"@motionscript/renderer-native": patch
---

Reflections, bounced light and `trace()` show models in their pose and morphs, which they left out. In scenes that move, less is worked out again for them: a mesh that is filled each frame takes about a third of the time it did, and the first frame of a large model is ready sooner.
