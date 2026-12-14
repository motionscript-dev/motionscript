---
"@motionscript/core": minor
"@motionscript/renderer": minor
---

**Breaking:** `richtext` (`RichText`) is gone, folded into `Text`, whose `runs` style stretches of one string. Documents now carry format 2: a saved format-1 document opens with each `richtext` row turned into a `text` row, its `spans` flattened into `text` and `runs`. `RichTextProps`, `TextSpan`, `Graphics2D.richText` and `textOps.flatten` go with it, `RichText` from `@motionscript/sdk/v1` too. By the repo's rules this takes a major release; it ships in a minor because the engine has not launched and has no outside users yet.
