---
"@motionscript/core": minor
"@motionscript/renderer": minor
"@motionscript/renderer-native": minor
---

A gradient in a mesh's `fill` now runs once over the whole object, seen from the front, in place of once on each face: from top to bottom it puts its first colour on the top face and its last on the bottom one, unbroken over every side and part. A picture, video, pattern or other 2D content in `fill` is laid once on each side, also beside a scanned material, whose `size` and `projection` used to tile it. The new `fillSpan` (`"object"` or `"side"`) chooses either for any of them. To tile a picture, give it as `maps: { color }`.
