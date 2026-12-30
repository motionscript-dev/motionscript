---
"@motionscript/renderer": patch
"@motionscript/renderer-native": patch
---

3D scenes come up sooner. Each material's program holds only what it draws with, a vertex passes on only what the material reads, and a page's materials are compiled as there is room for them, what a frame waits for first.

On Windows without a graphics card, a solid with a coat in the light of a soft box is no longer drawn black. There and on Direct3D 12, such a scene comes up in less than half the time.
