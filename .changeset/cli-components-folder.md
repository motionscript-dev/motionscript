---
"@motionscript/cli": minor
---

A document project's own node types: `components/<slug>/node.tsx` (and the files beside it) is compiled by every command and registered on the engine, with nothing installed in the project. A component imports `@motionscript/sdk/v1` and a kit's `/v1`, linked to the modules the command loaded. `check` reports compile errors by file and line, imports that cannot link and keys a kit already has, and warns where a component breaks the design rules; `nodes` lists components with their `origin`; `init --component "<Name>"` starts one.
