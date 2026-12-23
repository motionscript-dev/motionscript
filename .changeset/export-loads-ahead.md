---
"@motionscript/core": patch
"@motionscript/runtime": patch
---

An export starts the data a coming frame will need without waiting for it, and waits only for what the frame it is drawing shows. Before, each frame waited for everything the next 120 would need, one after another, so a film whose data changes from frame to frame spent most of its time waiting. `AssetManager.loadAt` takes `{ ahead: "start" }` for this; seeking and playback are unchanged.
