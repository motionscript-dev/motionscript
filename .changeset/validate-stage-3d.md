---
"@motionscript/core": patch
"@motionscript/cli": patch
---

Validation checks a 3D stage's `environment` and `post`: a kind the renderer does not draw (`"hdri"`, a `"vignette"` pass) or a field its kind lacks (`intensity` on `bloom`) is an issue, where the renderer dropped it without a word. A component built on the 3D stage module is checked the same way when a registry is given.
