---
"@motionscript/core": minor
"@motionscript/renderer": minor
"@motionscript/renderer-native": minor
"@motionscript/runtime": minor
"@motionscript/server": minor
"@motionscript/cli": minor
"@motionscript/math": minor
"@motionscript/docs": minor
---

**Breaking:** charts, maps and graphs are Library kits now, copied into a project and changed there, not packages: `@motionscript/charts` and `@motionscript/geography` end at 1.x, and `@motionscript/math` is `Latex` and what draws it.

Migration: a stored document needs nothing, as every node type that stays keeps its name, but a project needs the parts it uses. Run `motionscript check`, then the `motionscript add` lines it prints, such as `motionscript add charts/pieChart` or `motionscript add math`. In code, import them from `motionscript/` in place of the package.

- `motionscript kits "truss bridge" "river"` searches the kits, finished components and files Motionscript hosts for anyone to use, with a picture of each; `kits architecture/trussBridge` gives a part's props, commands and the camera that shows it whole. Molecules are a kit of them too. What was fetched once works offline.
- `motionscript add` copies parts into any project: one of ours, a whole kit, or anyone's from a public repository (`github:owner/repo/part#tag`) or a website. In a folder with a `video.json` they go to `components/<kit>/<part>/` and are node types at once; in code they go to `motionscript/`, whose `index.ts` exports each component and `nodes`. A kit that is not ours says what it would write and asks first, and is held to that exact version.
- `motionscript update` shows what a newer version changes, file by file, and keeps what was edited.
- `motionscript kit check` tests a kit you made and draws every part. The components of a kit can share code: `components/<kit>/<part>/node.tsx` imports `../shared/<file>`, which is loaded once for all of them.
- The kits' pages are under **Kits** in the docs, beside guides to adding a kit somebody else made and to publishing your own.

`Formulas` in `@motionscript/math` puts formulas inside a component of your own: `Formulas.load` in its `load`, `Formulas.typeset(latex, size)` for the outlines, and `Formulas.partBounds(node, "x^2")` for where a term is.
