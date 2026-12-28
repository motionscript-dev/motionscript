---
"@motionscript/core": minor
"@motionscript/sdk": minor
"@motionscript/renderer": minor
"@motionscript/renderer-native": minor
"@motionscript/react": minor
---

A host can find a 3D material on the object and point at it. `materialAt(point)`, on the player and on `PlaybackController`, resolves to the material that shows there: its node's `path`, the `part` where that has one of its own, and which of its `layers` (`null` for the material under them). `markMaterial({ path, part, layer, color })` lays a color over it, as much as it shows, until `markMaterial(null)`. A mark is the host's and never the document's: no screenshot and no export has it.
