---
"@motionscript/core": minor
"@motionscript/math": minor
---

**Breaking:** the `flash` command (a stretch of a shape's outline running along it) is gone from every shape and from the math kit (`boolean.flash`, `camera.flash`, `canvas3d.flash`, `ellipse.flash`, `hexagon.flash`, `number.flash`, `octagon.flash`, `path.flash`, `pentagon.flash`, `polygon.flash`, `polygram.flash`, `rect.flash`, `rightTriangle.flash`, `star.flash`, `text.flash`, `triangle.flash`, `video.flash`). By the repo's rules this takes a major release; it ships in a minor because the engine has not launched and has no outside users yet.

Migration: documents now carry format 3, and a saved format-2 document migrates on load with its `flash` commands dropped. A stretch travelling along an outline is a `progressTo` of `start` and `end`.
