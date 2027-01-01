---
"@motionscript/core": minor
"@motionscript/sdk": minor
"@motionscript/renderer": minor
"@motionscript/renderer-native": minor
"@motionscript/react": minor
---

- `nodeAt` tells which node is at a point of the frame by where a 3D node is drawn, not by the box around it, and `outlineNodes` draws a line around the true shape of 3D nodes over the picture.
- `materialAt(point)`, on the player and on `PlaybackController`, resolves to the material that shows there: its node's `path`, the `part` where that has one of its own, and which of its `layers` (`null` for the material under them). `markMaterial({ path, part, layer, color })` lays a color over it, as much as it shows, until `markMaterial(null)`.

An outline and a mark are the host's and never the document's: no screenshot and no export has them.
