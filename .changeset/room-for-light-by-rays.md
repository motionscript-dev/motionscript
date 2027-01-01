---
"@motionscript/renderer": patch
"@motionscript/renderer-native": patch
---

Light by `rays` is the same through every lens and from every distance. A long lens or a near camera could show more of a room than there was room to keep light for, and the walls turned too bright, in patches, from one frame of a move to the next. Light is now kept a little coarser there. Where even that is not enough, as for tens of thousands of separate things, the frame stays smooth and reports an issue. Light and reflections by `rays` also draw on Direct3D 12 from a server, whose compiler had refused them.
