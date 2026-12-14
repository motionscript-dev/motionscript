---
"@motionscript/cli": minor
---

`open` never imports a copy of a project on its own. When the project a document is linked to is gone from the editor, it answers `LINK_GONE` (with the `projectId`) instead of importing and relinking a new one. When an editor refuses to import an unlinked document beside projects of the same name (409 `NOT_LINKED`), `open` answers `NOT_LINKED` with the editor's `candidates`. Both import nothing and name the way on: `--into <projectId>` or `--new`; `open --new` now sends `new: true`, which an editor that does not know it ignores. Links in `.motionscript/editor.json` are kept per editor and workspace (the one `/status` reports), so a dev and a release build of an editor keep a link each; files written by earlier versions read as before.
