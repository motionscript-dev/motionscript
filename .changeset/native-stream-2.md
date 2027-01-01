---
"@motionscript/renderer": patch
---

The native export stream is version 4. Its 3D records carry this engine's scenes and packed textures, so a host process built from an earlier engine refuses the stream instead of drawing it wrong: update both together.
