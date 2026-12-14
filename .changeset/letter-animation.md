---
"@motionscript/core": minor
"@motionscript/renderer": minor
---

Letters move on their own. `Text` takes `letters`, one pose per letter (`x`, `y`, `scale`, `rotation`, `opacity`, `blur`; `x`, `y` and `blur` in ems of the type size), which the renderer draws per glyph without laying the text out again. `staggerIn` and `staggerOut` move the letters or words in or out one after another from one pose (`by`, `order`, `seed`, `spread`; a blur rise by default), and `animateLetters` moves the letters some ranges cover. Every node with children gains `staggerChildrenIn` and `staggerChildrenOut`, which cascade its children the same way in any `flow`, with `order`s that follow a grid or where freeform children stand. Every 2D node gains `blur`, in pixels. The schedule is public for a component's own cascades: `staggerRanks`, `staggerSchedule`, `staggerProgress`, `STAGGER_ORDERS` and `letterOps`.
