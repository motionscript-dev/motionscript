---
"@motionscript/core": minor
"@motionscript/math": minor
"@motionscript/cli": minor
"@motionscript/renderer": minor
"@motionscript/renderer-native": minor
---

**Breaking:** Charts, maps, molecules and graphs are Library kits now, copied into a project and changed there, not packages: `@motionscript/charts`, `@motionscript/geography` and `@motionscript/biology` end at 1.x, and `@motionscript/math` is `Latex` and what draws it. Add what a project uses: `motionscript add charts/pieChart`, `motionscript add math`. Every node type keeps its name, props and commands, so documents do not change; `motionscript check` says what to add for one that is not there.

Migration: run `motionscript check`, then the `motionscript add` lines it prints. `THEME.md` lists what a theme's plates are drawn with.

`Formulas` in `@motionscript/math` puts formulas inside a component of your own: `Formulas.load` in its `load`, `Formulas.typeset(latex, size)` for the outlines, and `Formulas.partBounds(node, "x^2")` for where a term is.

Surface shaders gain `to_camera(world)`, the direction from a point to the camera, and `to_world(local)` and `to_local(world)`, which place a point through the mesh's own transform. A shader that declares a function of one of these names keeps its own.
