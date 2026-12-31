---
"@motionscript/core": minor
"@motionscript/runtime": minor
"@motionscript/server": minor
"@motionscript/cli": minor
---

**Breaking:** `motionscript kits add` is now `motionscript add`, and copies go to `components/<kit>/<part>/`.

Migration: components already copied stay where they are and keep working; run `motionscript add` for new ones.

`motionscript add` copies kit parts into any project: one of Motionscript's (`motionscript add architecture/trussBridge`), a whole kit, or anyone's from a public repository (`github:owner/repo/part#tag`) or a website. In code they go to `motionscript/`, whose `index.ts` exports each component and `nodes`; in a folder with a `video.json` they are node types at once. A kit that is not ours says what it would write and asks first, and is held to that exact version. `motionscript update` shows what a newer version changes, file by file, and keeps what was edited. `motionscript kit check` tests a kit you made and draws every part.

The components of a kit can share code: `components/<kit>/<part>/node.tsx` imports `../shared/<file>`, which is loaded once for all of them, so a context made there is the same one in each.
