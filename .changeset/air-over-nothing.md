---
"@motionscript/renderer": patch
"@motionscript/renderer-native": patch
---

Fog of type `volume` lies over an empty background too: no hard line where the ground ends, over a `fill` or over nothing. It no longer paints what is far off black as well, which distance fog without a colour did under it.
