---
"@motionscript/code": minor
---

**Breaking:** Code's focus commands take lines and text instead of ranges. `highlight`/`resetHighlight` are now `spotlight`/`clearSpotlight`: `spotlight` keeps `lines` (`[3, 4, 7]`, counted from 1, in any order) or every occurrence of `text` bright (only inside `lines` when both are given) and dims the rest to `dim`. `highlightRows`/`resetRowHighlight` are now `highlight`/`clearHighlight`: `highlight` lays one band per run of neighbouring `lines`, painted with a `fill` (by default the theme's `accent` at 16%, white with no theme) and a `cornerRadius`. A spotlight or highlight that picks out nothing changes nothing and says so in a console warning, where a range of the wrong shape used to select every line. `remove` and `replace` still take a `target` range.
