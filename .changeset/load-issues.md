---
"@motionscript/core": minor
"@motionscript/runtime": minor
"@motionscript/server": minor
"@motionscript/browser": minor
"@motionscript/geography": minor
---

A map says when some of its tiles could not be loaded. The frames that needed them carry an issue of kind `data`, handed to `onIssue` by an export or a still and listed with the build errors of a preview, so a film is never quietly finished with holes in it. Any loader can report one: `load` is given a second argument, `report({ message, feature })`. The server engine's video renders and the browser's `exportScreenshot` take `onIssue` too. A document swap asks again for whatever could not be loaded, an equal document included, and tiles whose source has just stopped answering are asked for once instead of waited on, so a map can be moved with no connection.
