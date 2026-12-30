---
"@motionscript/core": minor
"@motionscript/sdk": minor
"@motionscript/math": patch
---

A component can stand on another one, in 3D as in 2D. The view a `Types.nodeRef()` entry reads has `fromHere(point)`, a point of yours as a point on that node, and `toHere(point)`, the way back. They count position, turn and scale and those of every group around either node, on the very frame that is drawn, and answer `null` where there is no such place, such as in another 3D canvas.

Migration: `frame` still works in 2D and is deprecated. `node.frame.x` and `node.frame.y` are `node.toHere({ x: 0, y: 0 })`, and any other point of that node goes in the same way, with no turning by hand. In 3D `frame` always read zero; it now says to use these.

- Math marks that follow another node (braces, brackets, arrows to it) also fit one stretched along one axis.
