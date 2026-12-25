---
"@motionscript/core": patch
"@motionscript/renderer": patch
---

Playback no longer stops at the cut to a 3D scene whose components bring surfaces written in WGSL (`Mat.shader`). The first time a machine drew one, it stood still for up to two and a half seconds while the surface was compiled; now those are compiled beside the frames before, as built-in materials are, from four seconds ahead. A frame that comes before they are ready waits for them instead of being shown without.
