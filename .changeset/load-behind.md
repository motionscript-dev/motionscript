---
"@motionscript/core": minor
"@motionscript/sdk": minor
---

A load a component can be drawn without says so: `loader.task(key, load, { before: "export" })`. A preview shows the frame and then again once the load is in, instead of standing still until it is; playback goes on through it, and exports, stills and screenshots wait for it as before.

`arrived(key)`, from `@motionscript/sdk/component`, is how far such a load has come in, from 0 to 1 over a moment after a paint went ahead of it, and always 1 in an export, so a component can ease it in instead of having it pop.
