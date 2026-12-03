---
"@motionscript/core": patch
---

Text that names no family of its own is measured, cut into runs and has its face declared in the host's family (`setHostTextFamily`), the face it is drawn in. It used to be measured with no family at all, which failed the track's build ("Failed to convert JavaScript value `Undefined` into rust type `String`"), and the host's face was never loaded.
