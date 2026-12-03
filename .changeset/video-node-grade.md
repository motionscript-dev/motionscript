---
"@motionscript/core": patch
---

`Video` takes a `preset`, the grade a video fill already carries: an adjustment chain plus a 0–1 `intensity`. It runs after `filters`, and the intensity mixes the whole chain against the ungraded frame. A change to `filters` or `preset` alone now repaints the picture; before, the drawn frame kept its old grade until another prop changed.
