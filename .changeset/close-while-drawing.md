---
"@motionscript/server": patch
"@motionscript/renderer-native": patch
"@motionscript/renderer": patch
---

`engine.close()` waits for a render under way, which ends after the frame it is drawing and rejects with `CLOSED`, as do those waiting behind it. Closing an engine while it drew 3D, or losing the GPU device, could end the whole Node process: the next device got the pipelines of the one before. `start()` on a closed engine rejects with `CLOSED` instead of throwing.
