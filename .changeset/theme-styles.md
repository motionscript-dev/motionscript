---
"@motionscript/core": minor
"@motionscript/renderer": minor
"@motionscript/sdk": minor
"@motionscript/cli": minor
---

Themes carry a style, not only colours and fonts.

- **Finishes:** `finish` on a shape or a 3D solid says how its colour is laid on (print, chalk, engraved lines). One WGSL function draws both.
- **Fallbacks:** a finish that does not compile draws the plain colour and reports the line in its own source. Any shader fill can name a `fallback` colour, and a surface material a `fallback` material.
- **Styles:** `variant` on any node takes a named style from the theme, under the node's own props: corners, lines, finish, lens and lights. Every built-in theme has `shape`, `panel`, `line`, `highlight`, `stage` and `solid`.
- **Six new themes** replace the old ones: Printed Atlas, Drafting Table, Chalkboard, Engraving, Woodblock and Field Notebook, each with a guide, a picture sheet and five finished scenes. They ship with the sdk as `@motionscript/sdk/themes/*`.
- **Command line:** `themes` points at each picture sheet, `themes <id>` gives the guide and names (`--all` for the file), `themes <id> --plate <plate>` one finished scene, and `themes sheet <id|path>` draws the sheet of any theme. `init --theme` writes the sheet and scenes into the project.
- **Check:** the rule `namedStyles` warns about shapes and solids with no style, and about corners, line weights, finishes and materials set by hand over one. A 3D stage's box is no longer reported as cut off, and a text is read for contrast once it has faded in.

The 23 previous command-line themes are gone; a project started in one keeps its compiled colours and text styles.
