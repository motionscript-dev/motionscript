---
"@motionscript/core": minor
"@motionscript/renderer": minor
"@motionscript/renderer-native": minor
"@motionscript/server": minor
"@motionscript/cli": minor
"@motionscript/math": minor
---

A picture with something missing no longer passes for a finished one, and what goes wrong in a 3D scene costs the scene no more than that.

- A picture, a sky or a model that can't be loaded is an issue of kind `data` with its address and the reason, on a frame that is drawn without it: a material keeps its plain colour, a studio lights the scene in place of a sky, a model is left out. A 3D component whose `render` throws is left out alone, and the issue names the component and its node.
- `motionscript still`, `render`, `review`, `filmstrip` and `compare` end with `NOT COMPLETE` and what the picture lacks: the node, the step, what is wrong with it and what would work. They exit with 3 when an object is missing, and `--json` has `complete` and `notDrawn`. `check` calls a missing object an error, `open` lists what `check` warns of, and with `--force` a component that doesn't load and a node type there isn't are told the same way.
- A solid with a wrong finishing step (`bevel`, `displace`, a sculpture's `groove` or `smooth`) is drawn without that step. A wrong form, cut, copy or place leaves the object out. A sculpture that asks for too much work is drawn coarser, and the message says the `detail` that fits.
- For hosts: `RenderIssue.lacks` is `"object"` or `"detail"`, the server engine takes an `onIssue`, and `loadResource3D` of a storage adapter now rejects with why a file can't be read, where it answered with nothing.
