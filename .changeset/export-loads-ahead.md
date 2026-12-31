---
"@motionscript/core": minor
"@motionscript/runtime": patch
---

A frame waits only for the data it draws with. `AssetManager.loadAt` loads that and nothing else, and the new `prefetch` starts what the coming frames need without waiting for it. Before, each frame of an export waited for everything the next 120 would need, one after another, so a film whose data changes from frame to frame spent most of its time waiting, and a seek waited for data it did not show.
