---
"@motionscript/core": minor
"@motionscript/renderer": minor
"@motionscript/cli": minor
---

A mesh takes all of its material beside its `fill`, as a part does: `maps`, `relief`, `coat`, `glass`, `subsurface`, `layers` and the rest, in a drawing, in a 3D node and in a document. They were left out without a word. `material: { … }` works as before, and wins where both say the same field.

A name that a mesh, a material, a group, a noise or a layer doesn't have is told with the nearest right one (`roughnes`: did you mean `roughness`?), and the object is drawn without it. In a drawing, a name from engine 1 is now told that way too instead of stopping it. `still`, `render` and `filmstrip` tell what a document states and nothing takes, as `check` does.
