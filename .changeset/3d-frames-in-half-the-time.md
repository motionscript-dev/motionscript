---
"@motionscript/core": patch
"@motionscript/renderer": patch
"@motionscript/renderer-native": patch
---

3D frames take less of the processor, with the same picture.

- A list of `instances` that a component makes anew each frame, and that says the same as the last, is compared with what was sent rather than written out again, also with colors by name. A list changed in place is still seen to have changed.
- Animated glTF models are posed without an array for each joint and moved by one compute pass a frame, where each had its own: 500 walking characters take less than half the time.
- The renderer's WebAssembly uses SIMD, which every browser with WebGPU has.
