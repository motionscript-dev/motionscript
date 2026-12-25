---
"@motionscript/core": minor
"@motionscript/renderer": minor
"@motionscript/renderer-native": minor
"@motionscript/server": minor
"@motionscript/cli": minor
---

A picture with something missing no longer passes for a finished one.

- `motionscript still`, `render`, `review`, `filmstrip` and `compare` end with `NOT COMPLETE` and what the picture lacks: the node, the step, what is wrong with it and what would work. They exit with 3 when an object is missing, and `--json` has `complete` and `notDrawn`. `check` calls a missing object an error.
- A solid with a wrong finishing step (`bevel`, `displace`, a sculpture's `groove` or `smooth`, an edit laid with `onto`) is drawn without that step. A wrong form, cut, copy or place still leaves the object out.
- A sculpture that asks for too much work is drawn coarser or without its last `smooth`, and the message says how far over it is and the `detail` that fits.
- `RenderIssue.lacks` is `"object"` or `"detail"`, and the server engine takes an `onIssue`.
- With `--force`, and in the commands that don't check the document first, a component that doesn't load and a node type there isn't are told the same way.
