---
"@motionscript/core": minor
"@motionscript/react": minor
"@motionscript/renderer": minor
---

A change made by hand has a session of its own: `const edit = player.beginEdit()`, then `edit.set(path, props)` as often as the pointer moves, and `edit.commit()` or `edit.cancel()`. It shows at the display's rate without the document changing, painted by the engine once a frame and never queued behind frames a slow GPU has not got to. A commit leaves the values standing until the next document is set, so nothing flashes back in between; a cancel puts back what the nodes held, without building the track again. Of two edits open at once, each is taken off alone.

`setNodeOverride` and `clearNodeOverrides` are gone, and so is `NodeOverride`: an edit takes `LiveProps`.

Playback skips frames on a GPU that can't draw them all in time, where it used to hand it every one and fall behind the sound.
