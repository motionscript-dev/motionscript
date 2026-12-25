---
"@motionscript/biology": patch
---

The outline of a molecule no longer asks its material for `castShadow`, which materials do not have: the outline is drawn without a shadow through its transform, and `macroMolecule`, `dnaHelix` and `smallMolecule` raise no render issue.
