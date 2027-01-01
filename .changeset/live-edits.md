---
"@motionscript/core": minor
"@motionscript/renderer": minor
"@motionscript/react": minor
---

**Breaking:** a change made by hand has a session of its own. `setNodeOverride` and `clearNodeOverrides` are gone from the player, and so is `NodeOverride`: an edit takes `LiveProps`.

Migration: a stored document needs nothing. In a host, `const edit = player.beginEdit()`, then `edit.set(path, props)` where it called `setNodeOverride(path, props)`, as often as the pointer moves, and `edit.commit()` or `edit.cancel()` where it called `clearNodeOverrides()`.

An edit shows at the display's rate without the document changing, painted once a frame and never queued behind frames a slow GPU has not got to. A commit leaves the values standing until the next document is set, so nothing flashes back in between. Of two edits open at once, each is taken off alone. A picture or a model that an edit names is loaded before the paint that shows it.

- Playback skips frames on a GPU that can't draw them all in time, where it used to hand it every one and fall behind the sound.
- A player asked about a node between a document swap and its paint (`getNodePropsAt`, `getNodeBoxes`, `pickNode` and the rest) answers for the frame showing.
