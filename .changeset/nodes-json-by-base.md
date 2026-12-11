---
"@motionscript/cli": minor
---

`nodes <type> --json` lists only what a type adds to its `base` (`node2d`, `node3d` or `audio`), plus any shared prop it describes differently, and names a chart style's presets instead of spelling them out. `nodes --json` and the new `nodes base --json` give each base's shared props and commands once, and the list gives each type's own commands. `--all` keeps the whole of each type, as before. `nodes text --json` goes from 7.4k to 1.8k characters, `nodes barChart --json` from 19.6k to 3.2k.
