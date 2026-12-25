---
"@motionscript/core": minor
"@motionscript/sdk": minor
"@motionscript/renderer": minor
"@motionscript/renderer-native": minor
---

`Solid.sculpt({ edits, symmetry, blend })` makes what grows or wears: animals, people, bones, rocks, cushions. It is one closed solid out of an ordered list of edits, each done to what the ones before it made, and every other step takes it.

- Forms flow into each other by a `blend` in scene units: `sphere`, `tube` (a radius for each point, and flat with `thickness`), `box`, `capsule`, `cylinder`, `torus`, `lathe`, `extrude`, and a `group` of edits placed as one. `mode: "carve"` takes one away.
- Work on the surface: `inflate`, `pull`, `pinch`, `flatten`, `groove`, `crease`, `smooth`, `noise`, `stamp` and `paint`, in a ball or along a line. `noise` can follow the line, for hair and bark.
- `onto: "front"` lays an edit on the surface as seen from there, so its depth needn't be guessed, and `of: "belly"` names the form it lies on where another stands in front.
- Each edit can have a `name`, which errors and notes say, and a `part` for its material. After a change only what it touches is made again, in a player beside the page while the one before stays in view.
- Its triangles are as fine as each edit needs within a budget counted in work, so a recipe gives the same mesh everywhere. Notes tell what the budget didn't allow, what work misses the surface, and which edit leaves loose crumbs.
