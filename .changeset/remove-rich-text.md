---
"@motionscript/core": minor
"@motionscript/renderer": minor
---

**Breaking:** `richtext` (`RichText`) is gone, folded into `Text`, whose `runs` style stretches of one string. `RichTextProps`, `TextSpan`, `Graphics2D.richText` and `textOps.flatten` go with it, `RichText` from `@motionscript/sdk/v1` too. By the repo's rules this takes a major release; it ships in a minor because the engine has not launched and has no outside users yet.

Migration: documents now carry format 2, and a saved format-1 document migrates on load: each `richtext` row becomes a `text` row, its `spans` flattened into `text` and `runs`, and a command's `spans` argument on it is dropped. Code that built a `RichText` builds a `Text` with `runs` instead.
