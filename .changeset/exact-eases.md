---
"@motionscript/core": patch
"@motionscript/cli": patch
---

Every standard ease now starts at exactly 0 and ends at exactly 1, so a node faded out with a sine ease is gone rather than left at an opacity of 1e-16.
