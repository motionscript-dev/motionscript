---
"@motionscript/core": minor
"@motionscript/sdk": minor
"@motionscript/geography": minor
---

A load a component can be drawn without says so: `loader.task(key, load, { before: "export" })`. A preview shows the frame and then again once the load is in, instead of standing still until it is; exports, stills and screenshots wait for it as before. A map's tiles are loaded this way, so it moves with the pointer while the ground ahead arrives.
