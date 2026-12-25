---
"@motionscript/cli": patch
"@motionscript/core": patch
---

`motionscript init` writes the document format of the engine it comes with, so a new project's 3D lights are not said to have a new scale. For a document that is older, the warning now says what ends it: write `"formatVersion": 4` once the lights are set again.
