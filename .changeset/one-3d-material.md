---
"@motionscript/core": minor
"@motionscript/sdk": minor
"@motionscript/renderer": minor
"@motionscript/renderer-native": minor
"@motionscript/math": minor
"@motionscript/geography": minor
---

**Breaking:** 3D has one lit material. `Mat.basic`, `standard`, `physical`, `phong`, `lambert`, `toon` and `matcap` are gone, and so are the material entries of a mesh beyond `fill`, `roughness`, `metalness`, `opacity`, `emission` and `emissionStrength`.

Migration: write `Mat.lit({ fill, … })`, with `shading: 'unlit'` or `'toon'` for the drawn ones. On a mesh, everything else goes in `material`, a group for each idea: `clearcoat: 1` is `material: { coat: {} }`, `sheen: 'red'` is `material: { sheen: { color: 'red' } }`, `transmission` is `glass`, `anisotropy` is `brushed`, `iridescence` is `film`, `normalMap` is `maps: { normal }`, `displacementMap` is `maps: { height }`, `mirror: 1` is `mirror: {}` and `unlit: true` is `shading: 'unlit'`. A model's `override` is `parts`. Setting an old name in code is an error that says the new one; a saved document drops it with an issue that does.

The renderer packs separate occlusion, roughness, metalness and opacity pictures into one texture, and a normal map's far detail makes a surface duller instead of glossier. A sprite's or a point's `map` is drawn on points too, and textures a scene has stopped drawing are freed.

A box with a `cornerRadius` has the texture coordinates of one without, so a picture lies the same way on both: before, those of four sides were turned and mirrored.

A material with `blend: 'additive'`, `'subtractive'` or `'multiply'` is drawn over what is behind it, where before it could hide it, a sprite's `rotation` turns it, and a normal map given as data has green up like one from a file. `MaterialOptions3D` and `DataTexture3D` are exported from the SDK.

Tweening `opacity`, `roughness`, `metalness`, `emission` or `emissionStrength` of a mesh that doesn't state it starts at what the mesh is drawn as, where before the value was lost, or with `emission` the frame. Any other 3D number or colour nobody set holds, and changes at the end of the tween.
