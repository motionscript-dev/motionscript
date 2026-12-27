---
"@motionscript/core": minor
"@motionscript/sdk": minor
"@motionscript/geography": minor
---

A load a component can be drawn without says so: `loader.task(key, load, { before: "export" })`. A preview shows the frame and then again once the load is in, instead of standing still until it is; playback goes on through it, and exports, stills and screenshots wait for it as before. A map's tiles are loaded this way, so it moves with the pointer while the ground ahead arrives. The tiles in the picture are made before those further on, coarse ones first, so ground still on its way is blurred and never a hole.

`arrived(key)`, from `@motionscript/sdk/component`, is how far such a load has come in, from 0 to 1 over a moment after a paint went ahead of it, and always 1 in an export: a map's ground sharpens and its buildings rise with it instead of popping.
