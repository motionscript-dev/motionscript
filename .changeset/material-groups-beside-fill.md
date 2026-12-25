---
"@motionscript/core": minor
---

**Breaking:** `Graphics3D` refuses `maps`, `relief`, `coat`, `glass` and the material's other groups beside a mesh's `fill`, where they were left out without a word. Write them in `material: { … }`, as the message says.

Migration: a stored document needs nothing; only drawings in code change.
