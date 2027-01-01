---
"@motionscript/core": minor
"@motionscript/sdk": minor
"@motionscript/renderer": minor
"@motionscript/cli": minor
"@motionscript/math": minor
---

Themes carry a style, not only colours and fonts.

- **Finishes:** `finish` on a shape or a 3D solid says how its colour is laid on (print, chalk, engraved lines). One WGSL function draws both, and the kits' charts, maps, molecules and plots take one too. A finish that does not compile draws the plain colour and reports the line in its own source.
- **Styles:** `variant` on any node takes a named style from the theme, under the node's own props: corners, lines, finish, lens and lights. Every built-in theme has `shape`, `panel`, `line`, `highlight`, `stage` and `solid`, and names of its own, such as Desktop 95's `window` and `button`.
- **Fallbacks:** any shader fill can name a `fallback` colour, and a surface material a `fallback` material.
- **Fifteen themes** take the place of the 23 there were: Printed Atlas, Drafting Table, Chalkboard, Engraving, Woodblock, Field Notebook, Darkroom, Home Screen, Signal, Airbrush, Mercado, Soft Goods, Desktop 95, Pocket Screen and Realism, each with a guide, a picture sheet and five finished scenes. They ship with the sdk as `@motionscript/sdk/themes/*`. A project started in an older one keeps its compiled colours and text styles.
- **Realism** is for 3D scenes that look photographed: six stages, each a whole setup of lens, lights, surroundings and exposure, materials by name such as `steel`, `marble` and `wax`, and a guide to size, form, material, light and camera with the numbers to use.
- **Command line:** `themes` points at each picture sheet, `themes <id>` gives the guide and names (`--all` for the file), `themes <id> --plate <plate>` one finished scene, and `themes sheet <id|path>` draws the sheet of any theme. `init --theme` writes the sheet and scenes into the project.
- **Check:** the rule `namedStyles` warns about shapes and solids with no style, and about corners, line weights, finishes and materials set by hand over one; `check` also says where a component wears a style whose finish it cannot take. `contrast` reads the ground from a shape's named style, a linear gradient included, and a text once it has faded in.
