---
"@motionscript/core": minor
"@motionscript/sdk": minor
"@motionscript/renderer": minor
"@motionscript/renderer-native": minor
"@motionscript/runtime": minor
"@motionscript/server": minor
"@motionscript/cli": minor
"@motionscript/math": minor
---

**Breaking:** 3D has one lit material, `Mat.lit`. `Mat.basic`, `standard`, `physical`, `phong`, `lambert`, `toon` and `matcap` are gone. A mesh keeps `fill`, `roughness`, `metalness`, `opacity`, `emission` and `emissionStrength`; every other thing a material can say goes in its `material`, a group for each idea. How a surface answers light is its `lighting`: `Lighting.realistic()`, `Lighting.toon({ ramp })` or `Lighting.unlit()`.

Migration: a saved document keeps opening. An old name is left out, with an issue that says the new one; in code it is an error that does.

- `Mat.standard({ color })` is `Mat.lit({ fill })`. `Mat.basic(…)` and `unlit: true` are `lighting: Lighting.unlit()`, `Mat.toon(…)` and `toon: true` are `lighting: Lighting.toon({ ramp })`; in a document, `material: { "lighting": { "type": "toon" } }`.
- `clearcoat: 1` is `material: { coat: {} }`, `sheen: "red"` is `sheen: { color: "red" }`, `transmission` is `glass`, `anisotropy` is `brushed`, `iridescence` is `film`, `mirror: 1` is `mirror: {}`, and `shading: "flat"` is `flat: true`.
- `normalMap` is `maps: { normal }`, and so for each picture; `displacementMap` is `maps: { height }`. `normalScale` and `displacementScale` are `relief: { normal, height }`.
- `faces`, `blend`, `wireframe` and `ior` keep their names, in `material`.
- A model's `override` is `parts`, as on every mesh.

What is new:

- A mesh takes a material's groups beside its `fill` too: `maps`, `relief`, `coat`, `glass`, `layers` and the rest. `material: { … }` wins where both say the same.
- A `canvas3d` takes a `lighting` for everything on it that says none of its own, so one line turns a whole scene into a drawing.
- A name that a mesh, a material or a group doesn't have is told with the nearest right one (`roughnes`: did you mean `roughness`?), and so is a value of the wrong kind. The object is drawn without it. `still`, `render` and `check` list them, and `engine.timeline()` returns them as `issues`.
- `materialTo` tweens a value nobody set from what the mesh is drawn as.
- `Paint3D.parts` lets a component of your own take materials for its named parts.

What looks different:

- A normal map's far detail makes a surface duller instead of glossier, and one given as data has green up, like one from a file.
- A box with a `cornerRadius` has the texture coordinates of one without: those of four sides were turned and mirrored.
- A material with `blend: "additive"`, `"subtractive"` or `"multiply"` is drawn over what is behind it, where it could hide it.
- Glass has its whole `tint` where it has no `thickness`, and gives back no more light than it gets under a sheen.
- A `fill` that is a stack of one plain colour is that colour, not a picture of it: it tweens as one and tints `maps.color`.
