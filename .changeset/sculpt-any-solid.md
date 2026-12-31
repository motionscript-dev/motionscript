---
"@motionscript/core": minor
"@motionscript/sdk": minor
"@motionscript/renderer": minor
"@motionscript/renderer-native": minor
---

`solid.sculpt({ edits })` wears and carves any closed solid: broken corners, welds, snow, letters and cracks in what is made of plain shapes. Its edges stay sharp and its parts keep their names where no edit changes them. A recipe says it as `of` on the `sculpt` step.

`inflate`, `noise`, `smooth` and `paint` take the same `mask` as a material's layers: `Mask.edges()`, `Mask.creases()`, `Mask.top()`, `Mask.bottom()` and `Mask.noise()`, one or a list. Several edits with one mask meet in the same places.

Small work on a large solid has small triangles of its own, down to a 32nd of those around it, and the rest stays coarse: a crack in a wall of 30 m takes a third of the triangles, each a third as long.

Sculptures are made on several threads where the renderer runs natively, two to four times faster, and are the same on any number of them. The modeler a page loads is 21 KB larger, gzipped.
