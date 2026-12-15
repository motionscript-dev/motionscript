---
"@motionscript/cli": minor
---

`open --workspace <folder|id|name>` imports only into an editor that has that workspace open; any other answers `WRONG_WORKSPACE` (naming the workspace that is open) and imports nothing. A workspace folder is matched by the id in its `workspace.json`. `editors` and `doctor` say which workspace each running editor has open (`doctor --json` editors carry `id`, `installed` and `workspace`). The workspace an editor's `/status` reports as `{ id, name }` now keys a document's link by its id: before, that object made the link unreadable, so the next `open` found none and imported again.
