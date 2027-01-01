---
"@motionscript/core": minor
"@motionscript/sdk": minor
"@motionscript/renderer": minor
"@motionscript/renderer-native": minor
---

A scatter's `mask` can be `near` another scatter or a node: `{ near: pebbles, radius: 0, outside: true }` keeps grass out of the pebbles, and without `outside` moss stands at their feet. `radius` counts from the outside of each copy, or from a node's surface.
