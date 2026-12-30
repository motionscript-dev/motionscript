---
"@motionscript/cli": minor
---

`motionscript kits` finds and copies parts of the Library kits, finished components and files Motionscript hosts for anyone to use. `kits "truss bridge" "river"` searches, one list per thing looked for, with a picture of each; `kits architecture/trussBridge` gives a part's props, commands and the camera that shows it whole; `kits add architecture/trussBridge` copies it into `components/truss-bridge/`, where it is the project's own. What was fetched once works offline.

Only what Motionscript signed is used. `check` does not apply the component design rules to a copied part.
