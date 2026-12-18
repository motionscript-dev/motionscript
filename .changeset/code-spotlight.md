---
"@motionscript/code": minor
---

**Breaking:** Code's focus commands take lines and text instead of ranges. `highlight`/`resetHighlight` are now `spotlight`/`clearSpotlight`: `spotlight` keeps `lines` (counted from 1, in any order) bright and dims the rest to `dim`; each is whole (`3`) or a part of one (`{ line: 6, text: 'user' }`, with `nth` for one of several on that line). `text` keeps every occurrence bright (only inside the whole `lines` when there are some). Text standing as whole tokens wins: `id` leaves `valid` dim, and counts inside a longer word only when it stands alone nowhere. `highlightRows`/`resetRowHighlight` are now `highlight`/`clearHighlight`: `highlight` lays one band per run of neighbouring `lines`, painted with a `fill` (by default the theme's `accent` at 16%, white with no theme), a `cornerRadius` and a `cornerStyle`. A spotlight or highlight that picks out nothing changes nothing and says so in a console warning, where a range of the wrong shape used to select every line. `remove` and `replace` still take a `target` range. New type: `CodeLinePart`.

Migration: in stored commands, first rename `highlight`/`resetHighlight` to `spotlight`/`clearSpotlight`, then `highlightRows`/`resetRowHighlight` to `highlight`/`clearHighlight`, and rewrite their ranges as `lines` and `text`.
