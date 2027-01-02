---
"@motionscript/core": patch
"@motionscript/renderer": patch
"@motionscript/renderer-native": patch
---

3D frames take less of the processor and the graphics card, with the same picture.

- A list of `instances` that a component makes anew each frame, and that says the same as the last, is compared with what was sent rather than written out again, also with colors by name. A list changed in place is still seen to have changed.
- Animated glTF models are posed without an array for each joint and moved by one compute pass a frame, where each had its own: 500 walking characters take less than half the time.
- Plain things are drawn in about half the time: a mesh without pictures or colors of its own hands its pixels only where it is and which way it faces, and a copy is 80 bytes, where it was 128.
- A scene where no color takes the tone curve (everything unlit, and no fog, background or effects) is drawn into one picture, where it was two: see-through sheets over each other take a third of the time.
- Many materials and shaders cost less each frame: what a shader that is given only numbers binds is kept, and so is the list of a material's pictures.
- The renderer's WebAssembly uses SIMD, which every browser with WebGPU has.
- Thousands of nodes added to an open scene, or taken from it, are there in less than half the time: an asset they share is looked at once, not once for each.
- A 3D component whose `render` read only plain values of its own state isn't run again until one changes. One that reads something else that changes (a module's variable) has to take it as state, `data` or `ctx.time`.
- Objects of one shape or one material are drawn with about a third of the graphics calls, and share one copy of what they are made of.
- Model files load sooner: their numbers are copied whole, where they were read one by one, and written out once.
- Copies drawn again as they were, and materials with pictures, cost less to recognize.
- What `distance` fog hides completely takes no time: shadow maps end where it does, and copies past it aren't drawn where its color is the background's.
- Copies that stay where they are kept in order of place, so those out of view are left out of the picture and its shadows however a scene lists them.
- Many draws are put in order by small keys, and a material or shape that many share is written once a frame.
- A shader is found by its source as it is, where a copy of it was made and read each frame.
